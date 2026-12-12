import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  JUDGE_RETRIES, MAX_IMAGES, acceptanceSection, askJudge, asProblems, captureHint, failedOf, faultSentence, judgeRequest, kindWords, missingCaptures,
  openProblems, parseAnswer, touchedSurfaces, type Ask, type JudgeInput, type LoadedCapture, type StoredAcceptance, type SurfaceRef,
} from "../src/lib/acceptance.js";
import { anthropicComplete, messageBody, type Complete, type Completion } from "../src/commands/chief-of-staff.js";
import { checkRole } from "../src/commands/agent-outputs.js";
import { addToManifestFile } from "../src/commands/evidence-command.js";
import { recordLooks, sha256File } from "../src/lib/look.js";
import type { EvidenceArtifact } from "../src/lib/evidence-manifest.js";
import { validate } from "../src/lib/schema.js";

const web: SurfaceRef = { kind: "web_page", name: "site", paths: ["web/**"] };
const cli: SurfaceRef = { kind: "terminal_session", name: "cli", paths: ["cmd/**"] };
const api: SurfaceRef = { kind: "api_only", name: "api", paths: ["server/**"] };
const docs: SurfaceRef = { kind: "generated_document", name: "report", paths: ["templates/*.html"] };
const lib: SurfaceRef = { kind: "none", name: "lib", paths: ["src/**"] };

const art = (over: Partial<EvidenceArtifact> = {}): EvidenceArtifact => ({
  id: "a", kind: "screenshot", file: "a.png", commit: "c1", check: null, observed: "holds", route: "/", viewport: null, line: "the page", role: "builder", ...over,
});

describe("which surfaces a change touched", () => {
  const all = [web, cli, api, docs, lib];
  it("matches the changed files to each surface's paths, whatever its kind", () => {
    expect(touchedSurfaces(all, ["web/app.css"]).map((s) => s.name)).toEqual(["site"]);
    expect(touchedSurfaces(all, ["cmd/main/run.go"]).map((s) => s.name)).toEqual(["cli"]);
    expect(touchedSurfaces(all, ["server/routes/users.py"]).map((s) => s.name)).toEqual(["api"]);
    expect(touchedSurfaces(all, ["templates/invoice.html"]).map((s) => s.name)).toEqual(["report"]);
    expect(touchedSurfaces(all, ["web/a.css", "cmd/b.go"]).map((s) => s.name)).toEqual(["site", "cli"]);
  });
  it("never touches a surface of kind none, and ignores files no surface covers", () => {
    expect(touchedSurfaces(all, ["src/index.ts"])).toEqual([]);
    expect(touchedSurfaces(all, ["README.md"])).toEqual([]);
    expect(touchedSurfaces([], ["web/a.css"])).toEqual([]);
  });
  it("reads paths written with backslashes", () => {
    expect(touchedSurfaces(all, ["web\\app.css"]).map((s) => s.name)).toEqual(["site"]);
  });
});

describe("the rule: whoever made the output looked at it", () => {
  it("asks for nothing when no surface was touched", () => {
    expect(missingCaptures([], [], "builder")).toEqual([]);
  });
  it("names the surface and what to capture, by kind", () => {
    const out = missingCaptures([web, cli, api], [], "builder");
    expect(out).toHaveLength(3);
    expect(out[0]).toContain('web page "site"');
    expect(out[0]).toContain("screenshot");
    expect(out[0]).toContain('--surface "site"');
    expect(out[1]).toContain('terminal output "cli"');
    expect(out[1]).toContain("text the program printed");
    expect(out[2]).toContain("response from the running service");
    for (const kind of ["web_page", "mobile_screen", "desktop_window", "terminal_session", "generated_document", "api_only", "other"] as const) {
      expect(captureHint(kind).length).toBeGreaterThan(10);
      expect(kindWords(kind).length).toBeGreaterThan(2);
    }
  });
  it("is met by one capture of any kind that someone looked at", () => {
    expect(missingCaptures([web], [art({ surface: "site" })], "builder")).toEqual([]);
    expect(missingCaptures([cli], [art({ surface: "cli", kind: "log", file: "out.txt", observed: "does_not_hold" })], "builder")).toEqual([]);
    expect(missingCaptures([web], [art({ surface: "Site", observed: "informational" })], "builder")).toEqual([]);
  });
  it("is not met by a capture nobody viewed, or a capture of another surface", () => {
    expect(missingCaptures([web], [art({ surface: "site", observed: "not_viewed" })], "builder")[0]).toContain("not viewed");
    expect(missingCaptures([web], [art({ surface: "cli" })], "builder")[0]).toContain("nothing you recorded is a capture of it");
    expect(missingCaptures([web], [art()], "builder")[0]).toContain("nothing you recorded is a capture of it");
  });

  describe("in `bsf check`", () => {
    let root: string;
    beforeEach(() => {
      root = mkdtempSync(join(tmpdir(), "bsf-look-"));
    });
    afterEach(() => rmSync(root, { recursive: true, force: true }));

    it.each(["builder", "hardener", "verifier"] as const)("holds the %s to it, with no evidence record at all", async (role) => {
      const faults = await checkRole(role, root, { touched: async () => [web] });
      expect(faults).toHaveLength(1);
      expect(faults[0]!.what).toContain('web page "site"');
      expect(faults[0]!.what).toContain(`--role ${role}`);
    });
    it("passes once a looked-at capture of the surface is recorded", async () => {
      const dir = join(root, "report");
      mkdirSync(join(dir, "files"), { recursive: true });
      // Nothing is recorded for a capture that does not exist yet.
      expect(addToManifestFile(dir, { role: "builder", kind: "screenshot", file: "a.png", observed: "holds", line: "The page.", surface: "site", commit: "c1", id: "a" }).ok).toBe(false);
      writeFileSync(join(dir, "a.png"), "x");
      recordLooks(dir, [sha256File(join(dir, "a.png"))], "ACDE", "2026-12-11T00:00:00Z");
      expect(addToManifestFile(dir, { role: "builder", kind: "screenshot", file: "a.png", observed: "holds", line: "The page.", surface: "site", commit: "c1", id: "a", seen: "ACDE" }).ok).toBe(true);
      expect(await checkRole("builder", root, { touched: async () => [web] })).toEqual([]);
    });
    it("asks nothing when the change touches nothing a person sees", async () => {
      const touched = async (): Promise<readonly SurfaceRef[]> => touchedSurfaces([lib], ["src/a.ts"]);
      for (const role of ["builder", "hardener", "verifier"] as const) expect(await checkRole(role, root, { touched })).toEqual([]);
    });
  });
});

describe("evidence --compare", () => {
  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "bsf-cmp-"));
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it("names an existing capture as context, and refuses one that is not recorded", () => {
    writeFileSync(join(dir, "old.png"), "x");
    writeFileSync(join(dir, "new.png"), "x");
    const base = { role: "builder", kind: "screenshot", observed: "holds", line: "x", surface: "site", commit: "c1" };
    expect(addToManifestFile(dir, { ...base, file: "new.png", id: "new", compare: "old" })).toMatchObject({ ok: false });
    expect(addToManifestFile(dir, { ...base, file: "old.png", id: "old", observed: "informational" }).ok).toBe(true);
    const r = addToManifestFile(dir, { ...base, file: "new.png", id: "new", compare: "old" });
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.manifest.artifacts.find((a) => a.id === "new")?.compare).toBe("old");
  });
  it("lets the hardener record evidence too", () => {
    writeFileSync(join(dir, "o.txt"), "x");
    expect(addToManifestFile(dir, { role: "hardener", kind: "log", file: "o.txt", observed: "holds", line: "x", surface: "cli", commit: "c1" }).ok).toBe(true);
  });
});

const png = (label: string): LoadedCapture => ({
  role: "builder", id: label, file: `${label}.png`, kind: "screenshot", observed: "holds", route: "/", viewport: "390x844", check: null, line: "The home page.",
  comparison: false, body: { type: "image", mediaType: "image/png", base64: "QUJD" },
});
const text: LoadedCapture = {
  role: "verifier", id: "out", file: "out.txt", kind: "log", observed: "holds", route: "mytool --help", viewport: null, check: null, line: "What it printed.",
  comparison: false, body: { type: "text", text: "usage: mytool [options]\n", cut: false },
};
const input = (surfaces: JudgeInput["surfaces"], earlier: JudgeInput["earlier"] = []): JudgeInput => ({
  commit: "c1", attempt: 1, goal: "Add a settings page", promises: ["The page lists the settings"], leftOut: ["Dark mode"], rules: "Keep pages dense.", surfaces, earlier,
});

describe("the question put to the judge", () => {
  it("sends a picture as an image block with its label, and the rest as text", () => {
    const r = judgeRequest(input([{ name: "site", kind: "web_page", captures: [png("home")] }]));
    expect(r.images).toHaveLength(1);
    expect(r.images[0]).toMatchObject({ mediaType: "image/png", base64: "QUJD" });
    expect(r.images[0]!.label).toContain("home.png");
    expect(r.user).toContain("Add a settings page");
    expect(r.user).toContain("The page lists the settings");
    expect(r.user).toContain("Dark mode");
    expect(r.user).toContain("Keep pages dense.");
    expect(r.user).toContain("<untrusted_text");
    const body = messageBody("m", r.system, r.user, { images: r.images, maxTokens: 4000 }) as { max_tokens: number; messages: { content: unknown[] }[] };
    expect(body.max_tokens).toBe(4000);
    const content = body.messages[0]!.content;
    expect(content[0]).toMatchObject({ type: "text" });
    expect(content).toContainEqual({ type: "image", source: { type: "base64", media_type: "image/png", data: "QUJD" } });
  });
  it("tells the judge what a surface is, from the picture's evidence, when the picture says so", () => {
    const r = judgeRequest(input([{ name: "site", kind: "web_page", captures: [png("home")], evidence: "app/dashboard/page.tsx renders the signed-in dashboard, with the spend chart and the run list." }]));
    expect(r.user).toContain("What this surface is, from the code: app/dashboard/page.tsx renders the signed-in dashboard, with the spend chart and the run list.");
  });
  it("says nothing about what a surface is when the picture gives no evidence", () => {
    const r = judgeRequest(input([{ name: "site", kind: "web_page", captures: [png("home")] }]));
    expect(r.user).not.toContain("What this surface is, from the code:");
  });
  it("sends a terminal's output, a response or a document as text, with no picture", () => {
    const r = judgeRequest(input([{ name: "cli", kind: "terminal_session", captures: [text] }]));
    expect(r.images).toEqual([]);
    expect(r.user).toContain("usage: mytool [options]");
    expect(r.user).toContain("mytool --help");
    expect((messageBody("m", r.system, r.user) as { messages: { content: unknown }[] }).messages[0]!.content).toBe(r.user);
  });
  it("cuts long text, caps the pictures, and says what it did not show", () => {
    const long: LoadedCapture = { ...text, body: { type: "text", text: "x".repeat(50_000), cut: true } };
    const many = Array.from({ length: MAX_IMAGES + 3 }, (_, i) => png(`p${i}`));
    const surfaces = Array.from({ length: 3 }, (_, i) => ({ name: `s${i}`, kind: "web_page" as const, captures: many.slice(i * 6, i * 6 + 6) }));
    const r = judgeRequest(input([{ name: "cli", kind: "terminal_session", captures: [long] }, ...surfaces]));
    expect(r.user.length).toBeLessThan(40_000);
    expect(r.user).toContain("cut to fit");
    expect(r.images.length).toBeLessThanOrEqual(MAX_IMAGES);
    expect(r.user).toContain("not shown");
  });
  it("hands over the existing output as context only, and lists earlier problems", () => {
    const old: LoadedCapture = { ...png("old"), comparison: true };
    const r = judgeRequest(input([{ name: "site", kind: "web_page", captures: [png("new"), old] }], [{ surface: "site", what: "Half the page is empty", where: "/" }]));
    expect(r.user).toContain("The existing output, for context only");
    expect(r.user).toContain("Half the page is empty");
    expect(r.user).toContain('"earlier"');
  });
  it("is the same for every kind of surface: nothing in the instructions names a stack", () => {
    const r = judgeRequest(input([{ name: "site", kind: "web_page", captures: [png("home")] }]));
    expect(r.system).not.toMatch(/react|css|html|browser|npm|python/i);
  });
});

describe("the model helper", () => {
  it("sends images as base64 image blocks and a larger answer cap when asked", async () => {
    let sent: { max_tokens?: number; messages?: { content: unknown }[] } = {};
    const fake = (async (_url: string, init: { body: string }) => {
      sent = JSON.parse(init.body) as typeof sent;
      return { ok: true, json: async () => ({ content: [{ type: "text", text: "hi" }], usage: { input_tokens: 5, output_tokens: 2 } }) };
    }) as unknown as typeof fetch;
    const done = await anthropicComplete("key", "some-model", fake)("sys", "user", { images: [{ label: "L", mediaType: "image/jpeg", base64: "AAAA" }], maxTokens: 4000 });
    expect(done).toMatchObject({ text: "hi", tokensIn: 5, tokensOut: 2 });
    expect(sent.max_tokens).toBe(4000);
    expect(JSON.stringify(sent.messages)).toContain('"media_type":"image/jpeg"');
    const plain = await anthropicComplete("key", "some-model", fake)("sys", "user");
    expect(plain?.text).toBe("hi");
    expect(sent.max_tokens).toBe(600);
    expect(sent.messages?.[0]?.content).toBe("user");
  });
});

const ask: Ask = { commit: "c1", attempt: 2, surfaces: [{ name: "site", kind: "web_page" }, { name: "cli", kind: "terminal_session" }], earlier: [] };
const good = (extra: Record<string, unknown> = {}): string =>
  JSON.stringify({
    schema: "acceptance/1", commit: "wrong", attempt: 9,
    surfaces: [
      { surface: "site", kind: "web_page", accept: false, problems: [{ what: "Half the page is empty.", where: "/", file: "home.png" }] },
      { surface: "cli", kind: "terminal_session", accept: true, problems: [] },
    ],
    earlier: [],
    ...extra,
  });

describe("the judge's answer", () => {
  it("fits schema/acceptance.json, and takes the commit and attempt from the question, not the answer", () => {
    const r = parseAnswer(`Here is my answer:\n${good()}`, ask);
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.result.commit).toBe("c1");
      expect(r.result.attempt).toBe(2);
      expect(validate("acceptance", r.result).ok).toBe(true);
    }
  });
  it("is refused when it does not fit, with a plain reason", () => {
    expect(parseAnswer("no json here", ask)).toMatchObject({ ok: false });
    expect(parseAnswer("{ not json }", ask)).toMatchObject({ ok: false });
    // no on a surface, with nothing said to fix
    const none = parseAnswer(good({ surfaces: [{ surface: "site", accept: false, problems: [] }, { surface: "cli", accept: true, problems: [] }] }), ask);
    expect(none.ok).toBe(false);
    // yes on a surface, with problems listed
    const both = parseAnswer(good({ surfaces: [{ surface: "site", accept: true, problems: [{ what: "x" }] }, { surface: "cli", accept: true, problems: [] }] }), ask);
    expect(both.ok).toBe(false);
  });
  it("must answer every surface asked about, once, and none that were not asked", () => {
    const missing = parseAnswer(good({ surfaces: [{ surface: "cli", accept: true, problems: [] }] }), ask);
    expect(missing).toMatchObject({ ok: false });
    if (!missing.ok) expect(missing.error).toContain('"site" is not answered');
    const extra = parseAnswer(good({ surfaces: [{ surface: "site", accept: true, problems: [] }, { surface: "cli", accept: true, problems: [] }, { surface: "other", accept: true, problems: [] }] }), ask);
    expect(extra.ok).toBe(false);
  });
  it("must answer each earlier problem, and cannot accept while one is still there", () => {
    const withEarlier: Ask = { ...ask, earlier: [{ what: "The title is cut off." }] };
    const unanswered = parseAnswer(good(), withEarlier);
    expect(unanswered.ok).toBe(false);
    if (!unanswered.ok) expect(unanswered.error).toContain("The title is cut off");
    const fixed = parseAnswer(good({ earlier: [{ what: "the title is cut off.", status: "fixed" }] }), withEarlier);
    expect(fixed.ok).toBe(true);
    const allYes = { surfaces: [{ surface: "site", accept: true, problems: [] }, { surface: "cli", accept: true, problems: [] }] };
    expect(parseAnswer(good({ ...allYes, earlier: [{ what: "The title is cut off.", status: "still_there" }] }), withEarlier).ok).toBe(false);
  });
});

describe("asking again, and the factory's own fault", () => {
  const request = { system: "s", user: "question", images: [] };
  const say = (text: string): Completion => ({ text, tokensIn: 10, tokensOut: 5 });

  it("asks again with the error said to the model, and takes the first answer that fits", async () => {
    const seen: string[] = [];
    const answers: (Completion | null)[] = [{ text: "", tokensIn: 0, tokensOut: 0, error: "the model API answered HTTP 529" }, say("nonsense"), say(good())];
    const complete: Complete = async (_s, user) => {
      seen.push(user);
      return answers.shift() ?? null;
    };
    const r = await askJudge(complete, request, ask);
    expect(r.ok).toBe(true);
    expect(r.calls).toBe(3);
    expect(seen[1]).toContain("HTTP 529");
    expect(seen[2]).toContain("was not accepted");
    expect(r.tokensIn).toBe(20);
  });
  it("gives up after two more tries and says why, in the factory's words", async () => {
    let calls = 0;
    const r = await askJudge(async () => {
      calls++;
      return say("not json");
    }, request, ask);
    expect(calls).toBe(1 + JUDGE_RETRIES);
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.reason).toContain("did not fit");
      expect(faultSentence(r.reason)).toMatch(/^the factory broke: the acceptance check could not run, because the model's answer did not fit/);
    }
  });
  it("treats a call that never answers as a fault too, never a pass", async () => {
    const r = await askJudge(async () => null, request, ask);
    expect(r).toMatchObject({ ok: false, calls: 3 });
  });
});

describe("what a no leaves behind", () => {
  const result = {
    schema: "acceptance/1" as const, commit: "c1", attempt: 2,
    surfaces: [
      { surface: "site", kind: "web_page" as const, accept: false, problems: [{ what: "Half the page is empty.", where: "/", file: "home.png" }, { what: "The title is cut off.", file: "not-a-capture.png" }] },
      { surface: "cli", kind: "terminal_session" as const, accept: true, problems: [] },
    ],
    earlier: [{ what: "The table overlaps the footer.", status: "still_there" as const }, { what: "A typo in the heading.", status: "fixed" as const }],
  };
  const files = { site: ["home.png", "other.png"], cli: ["out.txt"] };
  const asked = [{ surface: "site", what: "The table overlaps the footer.", where: "/list" }];

  it("fails the change on each problem, and on each earlier problem that is still there", () => {
    const failed = failedOf(result, files, asked);
    expect(failed.map((f) => f.what)).toEqual(["Half the page is empty.", "The title is cut off.", "The table overlaps the footer."]);
    expect(failed[0]).toMatchObject({ surface: "site", where: "/", file: "home.png", stillThere: false });
    // a file the judge names that was never shown falls back to the surface's first capture
    expect(failed[1]!.file).toBe("home.png");
    expect(failed[2]).toMatchObject({ stillThere: true, where: "/list", file: "home.png" });
    const problems = asProblems(failed);
    expect(problems.every((p) => p.blocks && p.next === "retry")).toBe(true);
    expect(problems[0]!.what).toBe("site: Half the page is empty.");
    expect(problems[2]!.observed).toContain("still there");
  });
  it("lists a problem that is still there only once when the judge also names it under its surface", () => {
    const again = { ...result, surfaces: [{ ...result.surfaces[0]!, problems: [{ what: "The table overlaps the footer." }] }, result.surfaces[1]!] };
    expect(failedOf(again, files, asked)).toHaveLength(1);
  });
  it("fails nothing when every surface is accepted and every earlier problem fixed", () => {
    const fine = { ...result, surfaces: [{ surface: "site", kind: "web_page" as const, accept: true, problems: [] }], earlier: [{ what: "x", status: "fixed" as const }] };
    expect(failedOf(fine, files)).toEqual([]);
  });

  const stored: StoredAcceptance = {
    status: "judged", commit: "c1", attempt: 2, result, earlier_asked: asked,
    captures: [
      { surface: "site", role: "builder", file: "home.png", route: "/", media_commit: "m1", media_prefix: "reports/2026-12-08/wi_1/builder-2" },
      { surface: "cli", role: "verifier", file: "out.txt", route: null, media_commit: "m2", media_prefix: "reports/2026-12-08/wi_1/verifier-2" },
    ],
  };
  it("gives the builder the attempt, and for each problem its surface, where, what, and the capture", () => {
    const section = acceptanceSection(stored)!;
    expect(section.attempt).toBe(2);
    expect(section.files_dir).toBe("/tmp/gh-aw/agent/bsf/gate-failures/files");
    expect(section.items).toHaveLength(3);
    expect(section.items[0]).toMatchObject({ surface: "site", where: "/", what: "Half the page is empty.", capture: { name: "1-home.png", media_commit: "m1", media_path: "reports/2026-12-08/wi_1/builder-2/home.png" } });
    expect(section.items[2]).toMatchObject({ still_there: true });
    expect(acceptanceSection({ ...stored, status: "skipped" })).toBeNull();
    expect(acceptanceSection({ ...stored, result: { ...result, surfaces: [], earlier: [] } })).toBeNull();
  });
  it("leaves open, for the next attempt, what is still wrong", () => {
    expect(openProblems(stored).map((p) => p.what)).toEqual(["Half the page is empty.", "The title is cut off.", "The table overlaps the footer."]);
    expect(openProblems(stored)[2]).toMatchObject({ surface: "site", where: "/list" });
    expect(openProblems(null)).toEqual([]);
  });
});
