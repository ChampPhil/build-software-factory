import { describe, it, expect } from "vitest";
import { spawn, spawnSync } from "node:child_process";
import { mkdtempSync, writeFileSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SUPERVISOR_SOURCE } from "../src/commands/supervisor-source.js";

/** Run the supervisor around `cmd` in `dir`; resolves with its exit code and output. */
function run(cmd: string, dir: string, ms: number, env: Record<string, string> = {}) {
  return new Promise<{ code: number | null; out: string }>((resolve) => {
    const p = spawn(process.execPath, ["--input-type=module", "-e", SUPERVISOR_SOURCE, cmd, dir], {
      env: { ...process.env, BSF_SUPERVISOR_GRACE_MS: "0", ...env },
    });
    let out = "";
    p.stdout.on("data", (d) => (out += d));
    p.stderr.on("data", (d) => (out += d));
    // Windows has no signal that reaches the app the supervisor started, so the
    // whole tree is ended there; otherwise every run left its app running.
    const stop = (): void => {
      if (process.platform === "win32" && p.pid !== undefined) spawnSync("taskkill", ["/pid", String(p.pid), "/T", "/F"]);
      else p.kill("SIGTERM");
    };
    const t = setTimeout(stop, ms);
    p.on("exit", (code) => {
      clearTimeout(t);
      resolve({ code, out });
    });
  });
}

describe("app supervisor (fix 1)", () => {
  it("does not restart the app for vite's temp files", async () => {
    const dir = mkdtempSync(join(tmpdir(), "sup-"));
    mkdirSync(join(dir, "node_modules"), { recursive: true });
    // The app writes a timestamp temp file every 300ms, like vite does.
    const app = `node -e "setInterval(()=>require('fs').writeFileSync('vite.config.ts.timestamp-'+Date.now()+'-abc123.mjs','x'),300)"`;
    const { out } = await run(app, dir, 4000);
    const starts = (out.match(/\[bsf\] app started/g) ?? []).length;
    expect(starts).toBe(1);
  }, 15000);

  const starts = (out: string): number => (out.match(/\[bsf\] app started/g) ?? []).length;
  const write = (dir: string, ms: number, text: string): void => void setTimeout(() => writeFileSync(join(dir, "main.js"), text), ms);

  it("keeps an edit made while the app is starting, and applies it when the grace ends", async () => {
    const dir = mkdtempSync(join(tmpdir(), "sup-"));
    writeFileSync(join(dir, "main.js"), "0");
    write(dir, 1000, "1");
    const { out } = await run(`node -e "setInterval(()=>{},1000)"`, dir, 11000, { BSF_SUPERVISOR_GRACE_MS: "4000" });
    expect(starts(out)).toBe(2);
    expect(out).toMatch(/a file changed \(main\.js\)/);
  }, 20000);

  it("restarts an app that has exited on the next edit, without waiting out the grace", async () => {
    const dir = mkdtempSync(join(tmpdir(), "sup-"));
    writeFileSync(join(dir, "main.js"), "0");
    write(dir, 2000, "1");
    const { out } = await run(`node -e "process.exit(1)"`, dir, 7000, { BSF_SUPERVISOR_GRACE_MS: "600000" });
    expect(starts(out)).toBe(2);
  }, 20000);

  it("does not restart for a file written again with the same content", async () => {
    const dir = mkdtempSync(join(tmpdir(), "sup-"));
    writeFileSync(join(dir, "main.js"), "0");
    write(dir, 1000, "0");
    const { out } = await run(`node -e "setInterval(()=>{},1000)"`, dir, 7000, { BSF_SUPERVISOR_GRACE_MS: "2000" });
    expect(starts(out)).toBe(1);
  }, 20000);

  it("exits 3 and names the file when a source file restarts it in a loop", async () => {
    const dir = mkdtempSync(join(tmpdir(), "sup-"));
    writeFileSync(join(dir, "main.js"), "0");
    // One write per start, like a tool that rewrites its own source on boot.
    const app = `node -e "setTimeout(()=>require('fs').writeFileSync('main.js',String(Date.now())),300);setInterval(()=>{},1000)"`;
    const { code, out } = await run(app, dir, 15000);
    expect(code).toBe(3);
    expect(out).toMatch(/restart loop caused by .*main\.js/);
  }, 20000);
});
