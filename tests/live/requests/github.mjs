/**
 * GitHub for the live driver, spending as little of the hour's 5,000 requests
 * as watching allows. Polling every few seconds with plain requests once spent
 * them all and stopped every tester for 40 minutes.
 *
 *  - Repeated reads are conditional: an unchanged answer is a 304, which does
 *    not count against the limit.
 *  - The factory's records come over git, which is not counted at all.
 *  - A spent hour is waited out to its reset instead of crashing a scenario.
 */
import { execFileSync } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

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

let mirror = null;
let fetched = 0;

/** A file on the factory's data ref, or null. */
export function dataFile(repo, path) {
  const auth = ["-c", "credential.helper=", "-c", "credential.helper=!gh auth git-credential"];
  if (mirror === null) {
    mirror = mkdtempSync(join(tmpdir(), "factory-data-"));
    run("git", ["init", "-q", "--bare", mirror]);
  }
  if (Date.now() - fetched > 2000) {
    // A shallow fetch into the same mirror while the ref moves under it can fail now and then.
    // One such failure must not end a whole live stage: try again, from a fresh mirror after the first.
    for (let tries = 1; ; tries++) {
      try {
        run("git", ["-C", mirror, ...auth, "fetch", "-q", "--depth=1", `https://github.com/${repo}.git`, "+refs/factory/data:refs/data"]);
        break;
      } catch (e) {
        if (tries >= 4) throw e;
        mirror = mkdtempSync(join(tmpdir(), "factory-data-"));
        run("git", ["init", "-q", "--bare", mirror]);
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 3000 * tries);
      }
    }
    fetched = Date.now();
  }
  let text;
  try {
    text = run("git", ["-C", mirror, ...auth, "show", `refs/data:${path}`]);
  } catch (e) {
    if (/does not exist|exists on disk, but not in/.test(String(e.stderr))) return null;
    throw e;
  }
  return JSON.parse(text);
}
