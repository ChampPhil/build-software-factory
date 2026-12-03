import { describe, it, expect } from "vitest";
import { isSetupCommit, SETUP_TRAILER } from "../src/commands/mine-repo.js";

describe("mining past corrections skips the factory's own setup", () => {
  it("knows a setup commit by its trailer, whatever it touched", () => {
    expect(isSetupCommit(`Fix the recipe\n\n${SETUP_TRAILER} 4711`, ["app/page.tsx"])).toBe(true);
  });

  it("knows an older setup commit by touching only the factory's own files", () => {
    expect(isSetupCommit("", [".factory/sandbox/manifest.json", ".github/workflows/factory-gates.yml"])).toBe(true);
    expect(isSetupCommit("", [".factory/sandbox/manifest.json", "src/db.ts"])).toBe(false);
    expect(isSetupCommit("", [])).toBe(false);
  });
});
