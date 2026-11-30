import { describe, it, expect } from "vitest";
import type { WaitingSetting } from "../lib/data";
import {
  countEnvKeys,
  effectiveDecision,
  filterWaitingSettings,
  sortWaitingSettings,
  summarizeSettings,
} from "../lib/env-view";

const SAMPLE: readonly WaitingSetting[] = [
  { name: "TMPDIR", where: "src/config.ts:40", decision: "ignore", client: false },
  { name: "USER", where: "src/config.ts:12", decision: "missing", client: false },
  { name: "NEXT_PUBLIC_APP_URL", where: "src/env.ts:3", decision: "use", client: true },
  { name: "CLERK_SECRET_KEY", where: "src/auth.ts:4", decision: "replace", client: false },
  { name: "STRIPE_SECRET_KEY", where: "src/billing.ts:9", decision: "fake", client: false },
  { name: "API_TOKEN", where: "src/api.ts:2", decision: "missing", client: false },
];

describe("environment settings view helpers", () => {
  it("sorts replace first, then missing, then decided, alphabetically within each group", () => {
    const sorted = sortWaitingSettings(SAMPLE);
    expect(sorted.map((r) => r.name)).toEqual([
      "CLERK_SECRET_KEY",
      "API_TOKEN",
      "USER",
      "NEXT_PUBLIC_APP_URL",
      "STRIPE_SECRET_KEY",
      "TMPDIR",
    ]);
  });

  it("computes effective decisions including undo back to missing", () => {
    const ignored = SAMPLE[0]!;
    const missing = SAMPLE[1]!;
    expect(effectiveDecision(ignored, undefined)).toBe("ignore");
    expect(effectiveDecision(ignored, "undo")).toBe("missing");
    expect(effectiveDecision(missing, "use")).toBe("use");
    expect(effectiveDecision(missing, "fake")).toBe("fake");
  });

  it("filters by waiting, decided, and case-insensitive name or file path", () => {
    expect(filterWaitingSettings(SAMPLE, "waiting", "").map((r) => r.name)).toEqual([
      "USER",
      "CLERK_SECRET_KEY",
      "API_TOKEN",
    ]);
    expect(filterWaitingSettings(SAMPLE, "decided", "").map((r) => r.name)).toEqual([
      "TMPDIR",
      "NEXT_PUBLIC_APP_URL",
      "STRIPE_SECRET_KEY",
    ]);
    expect(filterWaitingSettings(SAMPLE, "all", "auth.ts").map((r) => r.name)).toEqual([
      "CLERK_SECRET_KEY",
    ]);
    expect(filterWaitingSettings(SAMPLE, "all", "stripe").map((r) => r.name)).toEqual([
      "STRIPE_SECRET_KEY",
    ]);
  });

  it("updates live readiness counts as choices are staged", () => {
    const before = summarizeSettings(SAMPLE, {});
    expect(before).toEqual({
      total: 6,
      waiting: 3,
      replace: 1,
      missing: 2,
      use: 1,
      fake: 1,
      ignore: 1,
      decided: 3,
      staged: 0,
    });

    const after = summarizeSettings(SAMPLE, {
      CLERK_SECRET_KEY: "use",
      USER: "ignore",
      API_TOKEN: "fake",
    });
    expect(after.waiting).toBe(0);
    expect(after.decided).toBe(6);
    expect(after.staged).toBe(3);
    expect(after.use).toBe(2);
    expect(after.fake).toBe(2);
    expect(after.ignore).toBe(2);
  });

  it("counts unique variable names in a local env file while ignoring comments and blanks", () => {
    const env = [
      "# local dev values",
      "",
      "CLERK_SECRET_KEY=sk_test_123",
      "export API_TOKEN=abc",
      "USER=dev",
      "USER=override",
      "not-a-valid-line",
    ].join("\n");
    expect(countEnvKeys(env)).toBe(3);
    expect(countEnvKeys("")).toBe(0);
  });
});
