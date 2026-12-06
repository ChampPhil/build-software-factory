/**
 * The program that keeps the app running on the runner and restarts it when a
 * file it serves from changes. It is passed to `node --input-type=module -e`,
 * so it is a string; kept in its own file so a test can run it for real.
 *
 * What it must not do is restart on its own tools' noise. Vite writes
 * `vite.config.ts.timestamp-<ms>-<hash>.mjs` into the workspace every time it
 * starts; seen as "a file changed", it restarted the app, which wrote another
 * one, and the app never stayed up long enough to answer (fix 1).
 *
 *  - Files the repository ignores (`git check-ignore`) never restart it.
 *  - Known build-tool folders and temp files never restart it.
 *  - A file written again with the content it had at the start never restarts
 *    it: that is a build tool, not an edit.
 *  - A running app is not restarted in the first GRACE_MS after a start, so a
 *    build is not cut off by the next edit. The edit is kept and applied when
 *    the grace ends. Dropping it left the app serving old code, and when the
 *    half-edited build had failed, down for the rest of the run.
 *  - An app that has exited restarts on the next edit at once.
 *  - A file that restarted it and is written again as the new start begins is
 *    that start's own doing, and is let be.
 *  - Three restarts inside a minute, each for a write as the app started, is a
 *    loop: it says which file and exits 3.
 *
 * Arguments: the command (build then run), the workspace, optionally the
 * command for the first start only (the run alone, when the first build was
 * already done or restored by the caller), and the process mark last.
 */
export const SUPERVISOR_SOURCE = String.raw`import { spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readdirSync, readFileSync, statSync, watch } from "node:fs";
import { join } from "node:path";
const args = process.argv.slice(1);
const [cmd, dir] = args;
let first = args.length >= 4 ? args[2] : null;
const IGNORE = /(^|\/)(\.git|node_modules|\.venv|venv|target|bin|obj|dist|build|\.next|coverage|__pycache__|\.vite|\.turbo|\.cache|\.parcel-cache|\.svelte-kit|\.nuxt|\.angular|\.factory\/sandbox)(\/|$)|\.timestamp-\d+-[0-9a-f]+\.[cm]?[jt]s$|\.log$/;
const GRACE_MS = Number(process.env.BSF_SUPERVISOR_GRACE_MS ?? 60000);
const EARLY_MS = 10000;
const DEBOUNCE_MS = 1500;
let child = null, exited = false, timer = null, startedAt = 0;
let restarts = [];
let lastCause = null;
let atStart = new Map();
const pending = new Map();
const norm = (f) => String(f).split("\\").join("/");
const hashOf = (f) => {
  try {
    const st = statSync(join(dir, f));
    if (!st.isFile()) return null;
    if (st.size > 2000000) return st.size + ":" + st.mtimeMs;
    return createHash("sha1").update(readFileSync(join(dir, f))).digest("hex");
  } catch { return null; }
};
const listed = () => {
  const git = spawnSync("git", ["ls-files", "-co", "--exclude-standard", "-z"], { cwd: dir, encoding: "utf8", maxBuffer: 64000000 });
  if (git.status === 0) return git.stdout.split("\0").filter((f) => f && !IGNORE.test(f));
  const out = [];
  const walk = (at) => {
    for (const e of readdirSync(join(dir, at), { withFileTypes: true })) {
      const f = at ? at + "/" + e.name : e.name;
      if (IGNORE.test(f)) continue;
      if (e.isDirectory()) walk(f);
      else out.push(f);
    }
  };
  try { walk(""); } catch {}
  return out;
};
const start = () => {
  const now = first ?? cmd;
  first = null;
  atStart = new Map(listed().map((f) => [f, hashOf(f)]));
  pending.clear();
  exited = false;
  const mine = spawn("bash", ["-c", now], { cwd: dir, stdio: "inherit", detached: true });
  child = mine;
  mine.on("exit", (code) => {
    if (child !== mine) return;
    exited = true;
    console.log("[bsf] the app exited (" + code + "); the next edit starts it again");
    if (pending.size > 0) later(DEBOUNCE_MS);
  });
  startedAt = Date.now();
  console.log("[bsf] app started");
};
const stop = () => { const old = child; child = null; try { process.kill(-old.pid, "SIGTERM"); } catch {} };
process.on("SIGTERM", () => { stop(); process.exit(0); });
const gitIgnored = (f) => spawnSync("git", ["check-ignore", "-q", "--", f], { cwd: dir }).status === 0;
const later = (ms) => { clearTimeout(timer); timer = setTimeout(apply, ms); };
const apply = () => {
  if (child === null) return;
  const changed = [...pending].filter(([f]) => hashOf(f) !== (atStart.get(f) ?? null));
  if (changed.length === 0) { pending.clear(); return; }
  const wait = startedAt + GRACE_MS - Date.now();
  if (!exited && wait > 0) { later(wait); return; }
  restart(changed[0][0], changed.every(([, early]) => early));
};
const restart = (f, early) => {
  const now = Date.now();
  restarts = early ? [...restarts.filter((t) => now - t < 60000), now] : [];
  lastCause = f;
  stop();
  if (restarts.length >= 3) {
    console.log("[bsf] restart loop caused by " + f);
    process.exit(3);
  }
  console.log("[bsf] a file changed (" + f + "); restarting the app");
  setTimeout(start, DEBOUNCE_MS);
};
start();
watch(dir, { recursive: true }, (_e, raw) => {
  if (!raw) return;
  const f = norm(raw);
  if (IGNORE.test(f) || child === null || gitIgnored(f)) return;
  const age = Date.now() - startedAt;
  if (GRACE_MS > 0 && age < Math.min(EARLY_MS, GRACE_MS) && f === lastCause) return;
  pending.set(f, age < EARLY_MS);
  later(DEBOUNCE_MS);
});
`;
