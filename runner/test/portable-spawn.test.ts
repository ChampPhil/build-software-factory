import { describe, expect, it } from "vitest";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, win32 } from "node:path";
import { invocation, quoteForCmd, resolveOnPath, spawnSyncPortable } from "../src/lib/portable-spawn.js";

describe("programs start the same way on every platform", () => {
  it("starts a program directly everywhere but a Windows launcher", () => {
    expect(invocation("npm", ["i", "a b"], { platform: "linux" })).toEqual({ file: "npm", args: ["i", "a b"], verbatim: false });
    const exists = (p: string) => p === win32.join("C:\\bin", "git.exe");
    expect(invocation("git", ["log"], { platform: "win32", env: { PATH: "C:\\bin", PATHEXT: ".EXE;.CMD" }, exists })).toEqual({ file: win32.join("C:\\bin", "git.exe"), args: ["log"], verbatim: false });
  });

  it("sends a .cmd launcher through cmd.exe with every argument quoted", () => {
    const exists = (p: string) => p === win32.join("C:\\node", "npm.cmd");
    const inv = invocation("npm", ["install", "a b", "x&y"], { platform: "win32", env: { PATH: "C:\\node", PATHEXT: ".EXE;.CMD", ComSpec: "C:\\Windows\\cmd.exe" }, exists });
    expect(inv.file).toBe("C:\\Windows\\cmd.exe");
    expect(inv.verbatim).toBe(true);
    expect(inv.args.slice(0, 3)).toEqual(["/d", "/s", "/c"]);
    // Escaped for two parses: cmd.exe's, then the launcher's %*.
    expect(inv.args[3]).toContain('^^^"a^^^ b^^^"');
    expect(inv.args[3]).toContain('^^^"x^^^&y^^^"');
  });

  it("escapes quotes and trailing backslashes the C runtime's way, twice for a batch launcher", () => {
    expect(quoteForCmd('say "hi"', false)).toBe('^"say^ \\^"hi\\^"^"');
    expect(quoteForCmd("dir\\", false)).toBe('^"dir\\\\^"');
    expect(quoteForCmd("a&b", true)).toBe('^^^"a^^^&b^^^"');
  });

  it("finds a path given with or without its extension", () => {
    const exists = (p: string) => p === "C:\\r\\node_modules\\.bin\\eslint.cmd";
    expect(resolveOnPath("C:\\r\\node_modules\\.bin\\eslint", { PATHEXT: ".CMD" }, exists)).toBe("C:\\r\\node_modules\\.bin\\eslint.cmd");
    expect(resolveOnPath("nothing", { PATH: "C:\\x", PATHEXT: ".EXE" }, () => false)).toBeNull();
  });

  it.runIf(process.platform === "win32")("on Windows, a real .cmd launcher receives hostile arguments intact", () => {
    const dir = mkdtempSync(join(tmpdir(), "bsf-spawn-"));
    const echo = join(dir, "echo-args.js");
    writeFileSync(echo, "process.stdout.write(JSON.stringify(process.argv.slice(2)))");
    const launcher = join(dir, "echo args.cmd");
    writeFileSync(launcher, `@"${process.execPath}" "${echo}" %*\r\n`);
    const args = ["plain", "with space", "amp&ersand", 'quote"d', "pipe|x", "caret^", "pct%PATH%", "trailing\\"];
    const r = spawnSyncPortable(launcher, args, { encoding: "utf8" });
    expect(r.status, r.stderr).toBe(0);
    expect(JSON.parse(r.stdout)).toEqual(args);
  });
});
