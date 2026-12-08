import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { factoryBroke, readOrSay } from "../src/lib/factory-fault.js";
import { unmetNeeds } from "../src/lib/command-needs.js";
import { explainFailure } from "../src/commands/explain-failure.js";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");

describe("a part the factory relies on that cannot be read is said out loud", () => {
  it("writes one plain line that starts with what broke", () => {
    const lines: string[] = [];
    factoryBroke("the list could not be read", (t) => lines.push(t));
    expect(lines).toEqual(["the factory broke: the list could not be read\n"]);
  });

  it("returns what was read, and says nothing, when the read works", async () => {
    const lines: string[] = [];
    const got = await readOrSay("the list", async () => [1, 2], [], "Using none.", (t) => lines.push(t));
    expect(got).toEqual([1, 2]);
    expect(lines).toEqual([]);
  });

  it("says what could not be read, why, and what is done instead, then uses the stand-in", async () => {
    const lines: string[] = [];
    const got = await readOrSay(
      "the list of open requests",
      async () => {
        throw new Error("HTTP 502: bad gateway\nsecond line is not shown");
      },
      null,
      "Looking again.",
      (t) => lines.push(t),
    );
    expect(got).toBeNull();
    expect(lines).toHaveLength(1);
    expect(lines[0]).toBe("the factory broke: could not read the list of open requests (HTTP 502: bad gateway). Looking again.\n");
  });
});

describe("the model has no skip mode", () => {
  it("a command that asks the model stops in Actions without the key, whatever else it has", () => {
    for (const c of [["report", "store"], ["run", "fail-step"], ["talk", "run"]]) {
      const out = unmetNeeds(c, {}, { GITHUB_ACTIONS: "true", GH_TOKEN: "t", FACTORY_APP_PRIVATE_KEY: "k" }, () => null);
      expect(out.join(" "), c.join(" ")).toContain("ANTHROPIC_API_KEY");
    }
  });

  it("the live reporter stops without the App's key and id", () => {
    const out = unmetNeeds(["live", "start"], { role: "builder" }, { GITHUB_ACTIONS: "true" }, () => null);
    expect(out).toHaveLength(2);
    expect(out.join(" ")).toContain("FACTORY_APP_PRIVATE_KEY");
    expect(out.join(" ")).toContain("FACTORY_APP_CLIENT_ID");
  });

  it("the cheap model call in the CLI refuses to hand back nothing", () => {
    const cli = readFileSync(join(ROOT, "runner/src/cli.ts"), "utf8");
    const at = cli.indexOf("async function cheapComplete()");
    const body = cli.slice(at, cli.indexOf("\n}\n", at));
    expect(body).toContain("Promise<import(\"./commands/chief-of-staff.js\").Complete>");
    expect(body).not.toContain("? null");
    expect(body).toContain("die(");
  });

  it("explaining a failure takes a model; a model that errors falls back to the facts, which say so", async () => {
    const evidence = { step: "builder", never_started: [], failed_inside: [], recorded: null } as unknown as Parameters<typeof explainFailure>[0];
    const x = await explainFailure(evidence, async () => ({ text: "", tokensIn: 0, tokensOut: 0, error: "HTTP 500" }));
    expect(x.source).toBe("facts");
  });
});

describe("the CLI does not carry on from a read it needed", () => {
  const cli = readFileSync(join(ROOT, "runner/src/cli.ts"), "utf8");

  it("does not turn an unreadable factory.yaml into an empty one", () => {
    expect(cli).not.toMatch(/factoryConfig\(\)\.catch\(/);
  });

  it("does not turn an unreadable request list into 'no request is linked', which skips the verifier", () => {
    const at = cli.indexOf("A factory PR that touches only .factory/");
    const block = cli.slice(at, at + 1800);
    expect(block).not.toMatch(/\.ledger\(nowIso\(\)\)\.catch\(/);
  });

  it("does not carry on without the live reporter", () => {
    expect(cli).not.toContain("this step runs without it");
  });
});
