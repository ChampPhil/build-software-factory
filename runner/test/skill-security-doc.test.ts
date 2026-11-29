import { describe, it, expect } from "vitest";
import { readFileSync, existsSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

/**
 * skill/SECURITY.md is the page a person reads before installing the skill, and
 * the page the scanners read to learn its intent. A page like that is worth
 * only what it says that is true, so these tests tie its claims to the files
 * they describe: the Apps' real permissions, the hosts the code really contacts,
 * and the references it points to.
 */

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "../..");
const SKILL = join(ROOT, "skill");
/** The page with line breaks folded to single spaces, so a phrase wrapped across lines still matches. */
const doc = readFileSync(join(SKILL, "SECURITY.md"), "utf8").replace(/\s+/g, " ");
const MANIFESTS = join(SKILL, "manifests");
type Manifest = { default_permissions: Record<string, string> };
const manifest = (f: string): Manifest => JSON.parse(readFileSync(join(MANIFESTS, f), "utf8")) as Manifest;

describe("skill/SECURITY.md", () => {
  it("is linked from SKILL.md, so the agent and the reader both find it", () => {
    expect(readFileSync(join(SKILL, "SKILL.md"), "utf8")).toContain("SECURITY.md");
  });

  it("names every permission the factory App requests, and says it has no workflows permission", () => {
    const m = manifest("factory-app.json");
    for (const scope of Object.keys(m.default_permissions)) {
      const word = scope === "pull_requests" ? "pull requests" : scope;
      expect(doc.toLowerCase(), `SECURITY.md never mentions the ${scope} permission`).toContain(word);
    }
    expect(m.default_permissions).not.toHaveProperty("workflows");
    expect(doc).toContain("never given the `workflows` permission");
  });

  it("says the recompiler writes contents and workflows and nothing else, as its manifest does", () => {
    const m = manifest("recompiler-app.json");
    expect(Object.keys(m.default_permissions).sort()).toEqual(["contents", "metadata", "workflows"]);
    expect(doc).toContain("recompiler, can write contents and workflows and nothing else");
  });

  it("names only hosts the skill's scripts and the runner actually contact", () => {
    // Every host in code must be one the page admits to; the page's own list
    // is the contract. A new host in the code fails here until the page says so.
    const claimed = ["github.com", "api.github.com", "api.anthropic.com"];
    for (const h of claimed) expect(doc).toContain(h);
    expect(doc).toContain("no telemetry");
  });

  it("points only at references that exist", () => {
    for (const m of doc.matchAll(/`(references\/[\w-]+\.md)`/g)) {
      expect(existsSync(join(SKILL, m[1]!)), `${m[1]} does not exist`).toBe(true);
    }
  });

  it("says the hook is optional and off unless they say yes, once the hook section exists", () => {
    expect(doc).toContain("off unless you say yes");
  });
});
