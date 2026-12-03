import { describe, expect, it } from "vitest";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openNetworkAt } from "../src/lib/settings.js";

describe("the sandbox's network setting, read from a checkout", () => {
  const at = (yaml: string | null) => {
    const root = mkdtempSync(join(tmpdir(), "bsf-open-"));
    if (yaml !== null) {
      mkdirSync(join(root, ".factory", "definition"), { recursive: true });
      writeFileSync(join(root, ".factory", "definition", "factory.yaml"), yaml);
    }
    return root;
  };

  it("is open unless the owner turned it off", () => {
    expect(openNetworkAt(at(null))).toBe(true);
    expect(openNetworkAt(at("schema: factory/1\n"))).toBe(true);
    expect(openNetworkAt(at("sandbox:\n  open_network: true\n"))).toBe(true);
    expect(openNetworkAt(at("sandbox:\n  open_network: false\n"))).toBe(false);
    expect(openNetworkAt(at(":: not yaml"))).toBe(true);
  });
});
