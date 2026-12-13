import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { parse, parseDocument } from "yaml";
import { keptLine, mergePolicyPaths, mergeSettings, movedLine, settingLabel, showValue } from "../src/lib/settings-merge.js";
import { PAST_DEFAULTS, PAST_POLICY_PATHS } from "../src/lib/past-defaults.js";
import { getPath } from "../src/lib/settings.js";

/**
 * An upgrade moves a setting to the new default only when the owner never chose
 * its value, and says so about every setting it leaves. These tests go through
 * every setting the template has, not a few of them, because the rule is the
 * same for all and a rule checked on one key is a rule nobody has checked.
 */

const REPO = join(dirname(fileURLToPath(import.meta.url)), "../..");
const TEMPLATE = readFileSync(join(REPO, "templates/definition/factory.yaml"), "utf8");
const POLICY = readFileSync(join(REPO, "templates/definition/policy.yaml"), "utf8");

/** Every setting of the template, as dotted path and value. */
function settingsOf(text: string): Map<string, unknown> {
  const out = new Map<string, unknown>();
  const walk = (v: unknown, prefix: string): void => {
    if (v !== null && typeof v === "object" && !Array.isArray(v)) for (const [k, x] of Object.entries(v)) walk(x, prefix === "" ? k : `${prefix}.${k}`);
    else out.set(prefix, v);
  };
  walk(parse(text), "");
  return out;
}

/** The template with one setting changed, the way a file that was installed earlier would hold it. */
function withSetting(path: string, value: unknown, text = TEMPLATE): string {
  const doc = parseDocument(text);
  doc.setIn(path.split("."), value);
  return doc.toString({ lineWidth: 0 });
}

/** The template without one setting. */
function without(path: string, text = TEMPLATE): string {
  const doc = parseDocument(text);
  doc.deleteIn(path.split("."));
  return doc.toString({ lineWidth: 0 });
}

const ALL = settingsOf(TEMPLATE);

describe("a file that already matches the release", () => {
  it("is left byte for byte, with nothing reported", () => {
    const r = mergeSettings(TEMPLATE, TEMPLATE);
    expect(r.text).toBe(TEMPLATE);
    expect([r.moved, r.kept, r.added]).toEqual([[], [], []]);
    expect(r.problem).toBeUndefined();
  });
});

describe("a setting that is still an old default follows the new one", () => {
  // Every setting that has ever had a different default, each old value in turn.
  const cases = [...ALL].flatMap(([path, now]) => (PAST_DEFAULTS[path] ?? []).filter((old) => JSON.stringify(old) !== JSON.stringify(now)).map((old) => [path, old, now] as const));

  it("covers many settings, not one kind", () => {
    const groups = new Set(cases.map(([p]) => p.split(".")[0]));
    expect(cases.length).toBeGreaterThanOrEqual(10);
    expect([...groups]).toEqual(expect.arrayContaining(["models", "budget", "limits", "review"]));
  });

  it.each(cases)("%s: %j becomes %j", (path, old, now) => {
    const r = mergeSettings(withSetting(path, old), TEMPLATE);
    expect(r.moved.map((m) => m.path)).toEqual([path]);
    expect(r.moved[0]).toMatchObject({ was: old, now });
    expect(r.kept).toEqual([]);
    expect(settingsOf(r.text).get(path)).toEqual(now);
    // Nothing else in the file moved.
    const changed = [...settingsOf(r.text)].filter(([p, v]) => JSON.stringify(v) !== JSON.stringify(ALL.get(p)));
    expect(changed).toEqual([]);
  });

  it("keeps the owner's comment and spacing on the line it changes", () => {
    const installed = TEMPLATE.replace("  verifier: claude-sonnet-5-5", "  verifier:   claude-haiku-5-5   # cheap, for now");
    const r = mergeSettings(installed, TEMPLATE);
    expect(r.moved.map((m) => m.path)).toEqual(["models.verifier"]);
    expect(r.text).toContain("  verifier:   claude-sonnet-5-5   # cheap, for now");
    // Every other line is exactly as it was.
    expect(r.text.split("\n").filter((l) => !l.includes("verifier:"))).toEqual(installed.split("\n").filter((l) => !l.includes("verifier:")));
  });

  it("moves several at once and reports each", () => {
    let t = withSetting("models.builder", "claude-opus-5");
    t = withSetting("budget.monthly_usd", 200, t);
    t = withSetting("limits.step_time_budget_sec", 2700, t);
    const r = mergeSettings(t, TEMPLATE);
    expect(r.moved.map((m) => m.path).sort()).toEqual(["budget.monthly_usd", "limits.step_time_budget_sec", "models.builder"]);
    expect(settingsOf(r.text)).toEqual(ALL);
  });
});

describe("a setting the owner chose stays, and is reported", () => {
  const choice = (v: unknown): unknown => (typeof v === "boolean" ? !v : typeof v === "number" ? v + 1000.5 : "my-own-choice");
  const cases = [...ALL].filter(([, v]) => v !== null && typeof v !== "object").map(([path, now]) => [path, choice(now), now] as const);

  it("goes through every setting with a value", () => {
    expect(cases.length).toBeGreaterThan(60);
  });

  it.each(cases)("%s: %j stays; the default is %j", (path, mine, now) => {
    const r = mergeSettings(withSetting(path, mine), TEMPLATE);
    expect(r.moved).toEqual([]);
    expect(r.kept).toEqual([expect.objectContaining({ path, value: mine, newDefault: now })]);
    expect(settingsOf(r.text).get(path)).toEqual(mine);
  });

  it("is written in one plain line each", () => {
    const r = mergeSettings(withSetting("models.verifier", "claude-opus-5-5"), TEMPLATE);
    expect(keptLine(r.kept[0]!)).toBe(`kept your choice: ${settingLabel("models.verifier")} = claude-opus-5-5; the new default is claude-sonnet-5-5`);
    const m = mergeSettings(withSetting("models.verifier", "claude-haiku-5-5"), TEMPLATE).moved[0]!;
    expect(movedLine(m)).toBe(`${settingLabel("models.verifier")} was claude-haiku-5-5, which was only the old default; it is now claude-sonnet-5-5`);
  });

  it("does not report a setting that has no default to follow", () => {
    // `data.repo` and the test check are filled in for the repository; the release says nothing about them.
    const r = mergeSettings(withSetting("data.repo", "me/private-data", withSetting("existing_ci.test_check", "ci", TEMPLATE)), TEMPLATE);
    expect(r.kept).toEqual([]);
    expect(settingsOf(r.text).get("data.repo")).toBe("me/private-data");
    expect(settingsOf(r.text).get("existing_ci.test_check")).toBe("ci");
  });

  it("keeps a setting that is a whole block in the owner's file where the release has one value", () => {
    const installed = TEMPLATE.replace("  effort: medium", "  effort:\n    level: medium");
    const r = mergeSettings(installed, TEMPLATE);
    expect(r.kept.map((k) => k.path)).toEqual(["brainstorm.effort"]);
    expect(r.text).toBe(installed);
  });

  it("leaves a setting of the owner's own that the release has never heard of", () => {
    const installed = `${TEMPLATE}\nmy_team:\n  channel: "#factory"\n`;
    const r = mergeSettings(installed, TEMPLATE);
    expect(r.text).toBe(installed);
    expect(r.kept).toEqual([]);
  });
});

describe("a setting the file does not have yet gets the new default", () => {
  const cases = [...ALL].filter(([path]) => !["schema"].includes(path)).map(([path, now]) => [path, now] as const);

  it.each(cases)("%s is written as %j", (path, now) => {
    const r = mergeSettings(without(path), TEMPLATE);
    // Taking out a setting can empty its block; the block's other settings stay as they were.
    expect(r.added.map((a) => a.path)).toContain(path);
    expect(getPath(parse(r.text), path)).toEqual(now);
    expect(r.moved).toEqual([]);
  });

  it("borrows the model the owner chose for the role a new role grew out of", () => {
    // A release added `judge`, which is triage's job. The runner already lets it use triage's model
    // until the file names one; writing the default now must not undo the owner's choice of triage.
    const installed = without("models.judge", withSetting("models.triage", "my-triage-model"));
    const r = mergeSettings(installed, TEMPLATE);
    expect(r.added.find((a) => a.path === "models.judge")?.value).toBe("my-triage-model");
    // ...and when triage is on its default, the new role gets its own default.
    const plain = mergeSettings(without("models.judge"), TEMPLATE);
    expect(plain.added.find((a) => a.path === "models.judge")?.value).toBe("claude-haiku-5-5");
  });

});

describe("what it will not do", () => {
  it("leaves a file it cannot read exactly as it is, and says so", () => {
    const r = mergeSettings("models: [unclosed", TEMPLATE);
    expect(r.text).toBe("models: [unclosed");
    expect(r.problem).toMatch(/could not be read/);
    expect(mergeSettings(TEMPLATE, "a: [unclosed").problem).toMatch(/could not be read/);
  });

  it("a second run finds nothing left to do", () => {
    let t = withSetting("models.builder", "claude-opus-5");
    t = withSetting("limits.revisions", 9, t);
    t = without("review.every_days", t);
    const once = mergeSettings(t, TEMPLATE);
    const twice = mergeSettings(once.text, TEMPLATE);
    expect(twice.text).toBe(once.text);
    expect([twice.moved, twice.added]).toEqual([[], []]);
    // The owner's choice is still reported, every time, until they change it.
    expect(twice.kept.map((k) => k.path)).toEqual(["limits.revisions"]);
  });

  it("words values the way a person says them", () => {
    expect(showValue(true)).toBe("on");
    expect(showValue(false)).toBe("off");
    expect(showValue(null)).toBe("not set");
    expect(showValue(35)).toBe("35");
    expect(settingLabel("models.briefer")).toContain("briefer");
    expect(settingLabel("my_team.some_thing")).toBe("my team some thing");
  });
});

describe("the policy file gains protections and never loses one", () => {
  const without_ = (list: string, entry: string): string => {
    const doc = parseDocument(POLICY);
    const seq = doc.getIn(["paths", list], true) as { items: { value: unknown }[] };
    seq.items = seq.items.filter((i) => i.value !== entry);
    return doc.toString({ lineWidth: 0 });
  };

  it("adds the protection for the prompts an older policy lacks", () => {
    const old = without_("protected", ".github/bsf/**");
    expect(parse(old).paths.protected).not.toContain(".github/bsf/**");
    const r = mergePolicyPaths(old, POLICY);
    expect(r.added).toEqual([{ list: "protected", path: ".github/bsf/**" }]);
    expect(parse(r.text).paths.protected).toContain(".github/bsf/**");
  });

  it("does not put back a protection an earlier release shipped and the owner removed", () => {
    const old = without_("protected", ".github/dependabot.yml");
    const r = mergePolicyPaths(old, POLICY);
    expect(r.added).toEqual([]);
    expect(r.text).toBe(old);
  });

  it("adds a path to any list a release brings, and keeps every other entry", () => {
    const newer = `${POLICY.replace('    - ".factory/sandbox/**"\n', '    - ".factory/sandbox/**"\n    - ".railway/**"\n')}`;
    const r = mergePolicyPaths(POLICY, newer);
    expect(r.added).toEqual([{ list: "protected", path: ".railway/**" }]);
    const have = parse(r.text).paths.protected as string[];
    expect(have).toEqual(expect.arrayContaining(parse(POLICY).paths.protected as string[]));
  });

  it("is idempotent, and every path today's template lists is in the record of shipped paths or is the one new protection", () => {
    const once = mergePolicyPaths(without_("protected", ".github/bsf/**"), POLICY);
    expect(mergePolicyPaths(once.text, POLICY).added).toEqual([]);
    const today = parse(POLICY).paths as Record<string, string[]>;
    const unrecorded = Object.entries(today).flatMap(([list, entries]) => entries.filter((e) => !(PAST_POLICY_PATHS[list] ?? []).includes(e)).map((e) => `${list}: ${e}`));
    expect(unrecorded).toEqual(["protected: .github/bsf/**"]);
  });

  it("leaves a policy it cannot read as it is", () => {
    expect(mergePolicyPaths("paths: [", POLICY).problem).toMatch(/could not be read/);
  });
});

it("removes retired budget and role settings while keeping the owner?s monthly cap", () => {
  const withCap = withSetting("budget.monthly_usd", 70);
  const withShares = withSetting("budget.shares", { product_work: 60 }, withCap);
  const installed = withSetting("models.acceptance", "claude-sonnet-5-5", withShares);
  const merged = settingsOf(mergeSettings(installed, TEMPLATE).text);
  expect(merged.get("budget.monthly_usd")).toBe(70);
  expect(merged.get("budget.per_item_usd")).toBe(20);
  expect(merged.has("budget.shares.product_work")).toBe(false);
  expect(merged.has("models.acceptance")).toBe(false);
});

it("updates the original gardening permissions and preserves a custom policy", () => {
  const prior = withSetting("pipelines.gardening.may_change", ["code", "tests"], POLICY);
  const custom = withSetting("pipelines.gardening.may_change", ["code"], POLICY);
  expect(mergePolicyPaths(prior, POLICY).added).toContainEqual({ list: "pipelines.gardening.may_change", path: "guardrails:tighten" });
  expect(mergePolicyPaths(custom, POLICY).text).toBe(custom);
});
