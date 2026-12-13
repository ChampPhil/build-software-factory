import { describe, expect, it } from "vitest";
import { redactValues } from "../src/lib/redact.js";
import { secretValuesOf, type SandboxManifest } from "../src/commands/sandbox.js";

describe("redactValues", () => {
  it("replaces every occurrence of a secret value, wherever it appears in the text", () => {
    const out = redactValues("key=sk-abcdef123456 and again sk-abcdef123456 at the end", ["sk-abcdef123456"]);
    expect(out).toBe("key=[redacted] and again [redacted] at the end");
  });

  it("leaves a value shorter than 6 characters alone, so common short strings are not mangled", () => {
    expect(redactValues("port is 3000, debug=true", ["3000", "true"])).toBe("port is 3000, debug=true");
  });

  it("redacts the longest match first, so one secret being a prefix of another does not half-redact it", () => {
    const out = redactValues("short-key and short-key-long-suffix", ["short-key", "short-key-long-suffix"]);
    expect(out).toBe("[redacted] and [redacted]");
  });

  it("de-duplicates repeated secrets and tolerates an empty list", () => {
    expect(redactValues("abcdefabcdef", ["abcdef", "abcdef"])).toBe("[redacted][redacted]");
    expect(redactValues("nothing secret here", [])).toBe("nothing secret here");
  });
});

const manifest = {
  env: [
    { name: "PLAIN", value: "1" },
    { name: "DB_PASSWORD", secret: "DB_PASS" },
    { name: "STRIPE_KEY", kind: "test_mode", value: "x" },
  ],
} as unknown as SandboxManifest;

describe("secretValuesOf", () => {
  it("includes every value the secret blob holds, named by a variable or not", () => {
    const values = secretValuesOf(manifest, {}, "DB_PASS=db-secret-value\nUNUSED_BY_ANY_VAR=also-a-secret\n");
    expect(values).toContain("db-secret-value");
    expect(values).toContain("also-a-secret");
  });

  it("includes the resolved value of a secret-backed or test_mode variable from the sandbox's own env", () => {
    const values = secretValuesOf(manifest, { DB_PASSWORD: "resolved-db-value", STRIPE_KEY: "resolved-stripe-value", PLAIN: "1" });
    expect(values).toContain("resolved-db-value");
    expect(values).toContain("resolved-stripe-value");
    expect(values).not.toContain("1");
  });

  it("is empty, not thrown, when there is no secret blob and no secret-backed variable is resolved", () => {
    expect(secretValuesOf(manifest, { PLAIN: "1" })).toEqual([]);
  });
});
