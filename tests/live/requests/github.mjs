/**
 * GitHub for the live driver, spending as little of the hour's 5,000 requests
 * as watching allows. Polling every few seconds with plain requests once spent
 * them all and stopped every tester for 40 minutes.
 *
 *  - Repeated reads are conditional: an unchanged answer is a 304, which does
 *    not count against the limit.
 *  - The factory's records are read through the same conditional requests, by
 *    the commit the data ref points at. Cloning a bare mirror for each read
 *    used up this computer's memory and stopped a live run twice; the API
 *    holds nothing here.
 *  - A spent hour is waited out to its reset instead of crashing a scenario.
 */
import { execFileSync } from "node:child_process";

const pause = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
const run = (cmd, args, input) => execFileSync(cmd, args, { encoding: "utf8", maxBuffer: 64 * 1024 * 1024, input, stdio: ["pipe", "pipe", "pipe"] });

/** Split what `gh api -i` printed into status, etag and body. */
export function parseResponse(text) {
  const at = text.search(/\r?\n\r?\n/);
  const head = at === -1 ? text : text.slice(0, at);
  return {
    status: Number(/^HTTP\/\S+ (\d+)/.exec(head)?.[1] ?? 0),
    etag: /^etag:\s*(.+?)\s*$/im.exec(head)?.[1] ?? null,
    body: at === -1 ? "" : text.slice(at).replace(/^\r?\n\r?\n/, ""),
  };
}

/** Until the limit resets; asking this costs nothing. */
function untilReset() {
  const reset = JSON.parse(run("gh", ["api", "rate_limit"])).resources.core.reset;
  const ms = Math.max(5000, reset * 1000 - Date.now() + 2000);
  process.stderr.write(`the hour's requests are spent; waiting ${Math.round(ms / 1000)}s for the reset\n`);
  pause(ms);
}

export function gh(args, input) {
  for (let attempt = 1; ; attempt += 1) {
    try {
      return run("gh", args, input);
    } catch (e) {
      const text = String(e.stderr ?? e.message);
      if (/HTTP 304/.test(text)) throw Object.assign(new Error(text.trim()), { notModified: true });
      if (/API rate limit exceeded/i.test(text)) {
        untilReset();
        continue;
      }
      // A dropped connection is this machine's, not the factory's: waited out for longer.
      const offline = /error connecting to|connection (reset|refused)|timeout|EOF/i.test(text);
      if (attempt >= (offline ? 12 : 4) || /HTTP 404|HTTP 422/.test(text)) throw new Error(text.trim());
      pause(Math.min(attempt * 2000, 15000));
    }
  }
}

const seen = new Map();

/** GET a REST path, asking only whether it changed when it has been read before. */
export function api(path) {
  const known = seen.get(path);
  try {
    const got = parseResponse(gh(["api", "-i", ...(known === undefined ? [] : ["-H", `If-None-Match: ${known.etag}`]), path]));
    const value = JSON.parse(got.body);
    if (got.etag !== null) seen.set(path, { etag: got.etag, value });
    return value;
  } catch (e) {
    if (e.notModified === true && known !== undefined) return structuredClone(known.value);
    throw e;
  }
}

/** The text a GitHub file answer carries (`content`, base64), or null when it carries none (a file over 1 MB). */
export function decodeContents(answer) {
  if (answer === null || typeof answer !== "object" || Array.isArray(answer)) return null;
  if (answer.encoding !== "base64" || typeof answer.content !== "string" || answer.content === "") return null;
  return Buffer.from(answer.content, "base64").toString("utf8");
}

/** True when an error is GitHub saying the thing is not there. */
const missing = (e) => /HTTP 404|Not Found/.test(String(e.message));

/**
 * A JSON file on the factory's data ref, or null when the ref or the file is not there.
 *
 * The ref is read first, then the file at the commit it names. A commit never
 * changes, so reading a file at it again costs nothing; only the ref is asked
 * about again, and an unchanged ref is a free 304.
 */
export function dataFile(repo, path) {
  let commit;
  try {
    commit = api(`repos/${repo}/git/ref/factory/data`).object.sha;
  } catch (e) {
    if (missing(e)) return null;
    throw e;
  }
  let answer;
  try {
    answer = api(`repos/${repo}/contents/${path}?ref=${commit}`);
  } catch (e) {
    if (missing(e)) return null;
    throw e;
  }
  if (Array.isArray(answer)) return null;
  // A file over 1 MB comes without its text; the blob has it.
  const text = decodeContents(answer) ?? decodeContents(api(`repos/${repo}/git/blobs/${answer.sha}`));
  return text === null ? null : JSON.parse(text);
}
