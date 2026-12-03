import { describe, it, expect } from "vitest";
import { mkdtempSync, mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { homeWritesToKeep, recordFor } from "../src/commands/command-cache.js";

describe("an install outside the checkout comes back with the cached step", () => {
  it("keeps what a step wrote under the home folder, read later or not, but not download caches", () => {
    const home = mkdtempSync(join(tmpdir(), "home-"));
    const kept = homeWritesToKeep(
      [
        join(home, ".local", "bin", "uvicorn"),
        join(home, ".local", "lib", "python3.12", "site-packages", "fastapi", "__init__.py"),
        join(home, ".cache", "pip", "http", "a"),
        join(home, ".npm", "_cacache", "index"),
        "/usr/lib/x",
      ],
      home,
    );
    expect(kept).toEqual([
      join(home, ".local", "bin", "uvicorn"),
      join(home, ".local", "lib", "python3.12", "site-packages", "fastapi", "__init__.py"),
    ]);
  });

  it("records the kept files as entries the restore must produce", () => {
    const home = mkdtempSync(join(tmpdir(), "home-"));
    const ws = mkdtempSync(join(tmpdir(), "ws-"));
    mkdirSync(join(home, ".local", "bin"), { recursive: true });
    writeFileSync(join(home, ".local", "bin", "tool"), "#!/bin/sh\n");
    const r = recordFor(ws, "pip install --user .", [], [], [], [join(home, ".local", "bin", "tool"), join(home, ".local", "gone")], home);
    expect(r.outside).toEqual([join(home, ".local", "bin", "tool")]);
    expect(r.entries).toContainEqual({ path: join(home, ".local", "bin", "tool"), type: "file" });
  });
});
