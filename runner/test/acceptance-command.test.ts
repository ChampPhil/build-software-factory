import { describe, expect, it } from "vitest";
import { agentGate, judged } from "../src/commands/verdict.js";
import { gateFailures, verifierSection } from "../src/commands/run-lifecycle.js";
import { diffText, runAcceptance, withCaptureFiles, earlierFor, type AcceptanceEnv } from "../src/commands/acceptance.js";
import type { Complete, Completion } from "../src/commands/chief-of-staff.js";
import type { StoredReport } from "../src/commands/pr-report.js";
import { notAffectedOf, type StoredAcceptance } from "../src/lib/acceptance.js";
import type { EvidenceArtifact } from "../src/lib/evidence-manifest.js";
import type { Surface } from "../src/lib/surfaces.js";

const surface = (kind: Surface["kind"], name: string, path: string): Surface => ({ kind, name, paths: [path], start: null, sizes: null });
const SURFACES = [surface("web_page", "site", "web/**"), surface("terminal_session", "cli", "cmd/**"), surface("none", "lib", "src/**")];

const artifact = (over: Partial<EvidenceArtifact>): EvidenceArtifact => ({
  id: "home", kind: "screenshot", file: "home.png", commit: "c1", check: null, observed: "holds", route: "/", viewport: "390x844", line: "The home page.", role: "builder", surface: "site", ...over,
});

const stored = (role: string, artifacts: EvidenceArtifact[], over: Partial<StoredReport> = {}): StoredReport => ({
  role, attempt: 1, commit: "c1",
  report: { schema: "pr-report/2", summary: [], blocks: [] },
  media_commit: `m-${role}`, media_prefix: `reports/2026-12-08/wi_1/${role}-1`, inline: {}, problems: [],
  manifest: { schema: "evidence-manifest/1", artifacts }, stored_at: "2026-12-08T00:00:00Z", ...over,
});

const verifier = (): StoredReport =>
  stored("verifier", [], { report: { schema: "pr-report/2", summary: [], blocks: [], answers: [{ promise: "The page lists the settings", answer: "holds", seen: "directly", evidence: "opened it and saw the list" }] } });

const reply = (surfaces: unknown[], earlier: unknown[] = []): Completion => ({ text: JSON.stringify({ schema: "acceptance/1", surfaces, earlier }), tokensIn: 100, tokensOut: 50 });
const NO = { surface: "site", kind: "web_page", accept: false, problems: [{ what: "Half the page is empty below the form.", where: "/", file: "home.png" }] };
const YES = { surface: "site", kind: "web_page", accept: true, problems: [] };

function env(over: Partial<AcceptanceEnv> & { complete?: Complete | null } = {}): AcceptanceEnv {
  return {
    workItem: "wi_1", commit: "c1", attempt: 1, now: "2026-12-08T00:00:00Z",
    item: { id: "wi_1", goal: "Add a settings page", agreed: { left_out: ["Dark mode"] } },
    surfaces: SURFACES, changed: ["web/settings.html"], reports: [stored("builder", [artifact({})])], previous: null, rules: "Keep pages dense.",
    promises: ["The page lists the settings"],
    readMedia: async (_commit, path) => Buffer.from(`bytes of ${path}`),
    complete: async () => reply([YES]), model: "some-model", ...over,
  };
}

/** Counts the calls and remembers what it was asked. */
function recorder(answers: (Completion | null)[]): { complete: Complete; users: string[]; images: number[] } {
  const users: string[] = [];
  const images: number[] = [];
  return {
    users, images,
    complete: async (_system, user, options) => {
      users.push(user);
      images.push(options?.images?.length ?? 0);
      return answers.shift() ?? null;
    },
  };
}

describe("a change that touches nothing a person sees", () => {
  it("skips the judge without asking the model, and says why in one line", async () => {
    const r = recorder([]);
    const out = await runAcceptance(env({ changed: ["docs/readme.md", "src/a.ts"], reports: [], complete: r.complete }));
    expect(out.stored.status).toBe("skipped");
    expect(out.stored.note).toMatch(/touches no surface that a person sees or reads/);
    expect(r.users).toEqual([]);
    expect(out.report.report.problems).toBeUndefined();
    expect(out.report.acceptance?.status).toBe("skipped");
  });
  it("skips when the repo's only surfaces are of kind none", async () => {
    const r = recorder([]);
    const out = await runAcceptance(env({ surfaces: [surface("none", "lib", "src/**")], changed: ["src/a.ts"], reports: [], complete: r.complete }));
    expect(out.stored.status).toBe("skipped");
    expect(out.stored.note).toMatch(/names nothing that a person sees or reads, and no role captured anything/);
    expect(out.stored.note).not.toMatch(/lists no surface/);
    expect(r.users).toEqual([]);
  });
  it("says so when the picture named a surface but not the files that make it, without saying it named none", async () => {
    const out = await runAcceptance(env({ surfaces: [], couldNotPlace: ["web app"], changed: ["app/dashboard/page.tsx"], reports: [], complete: recorder([]).complete }));
    expect(out.stored.status).toBe("skipped");
    expect(out.stored.note).toContain('names "web app" but does not say which files make it');
  });
  it("says so when the picture could not be read and nothing was captured", async () => {
    const out = await runAcceptance(env({ surfaces: [], pictureUnreadable: true, changed: ["app/dashboard/page.tsx"], reports: [], complete: recorder([]).complete }));
    expect(out.stored.status).toBe("skipped");
    expect(out.stored.note).toContain("could not be read, and no role captured anything");
  });
});

describe("whether a change is judged does not depend on the picture agent starting the app", () => {
  // The web app is known only as a surface the picture agent could not start: it has its files, and `start: null`.
  const unstarted: Surface = { kind: "web_page", name: "dashboard", paths: ["app/**"], start: null, sizes: null };
  it("judges a change to the files of a surface that was never started", async () => {
    const r = recorder([reply([{ ...YES, surface: "dashboard" }])]);
    const shot = artifact({ surface: "dashboard" });
    const out = await runAcceptance(env({ surfaces: [unstarted], changed: ["app/dashboard/page.tsx"], reports: [stored("verifier", [shot])], complete: r.complete }));
    expect(out.stored.status).toBe("judged");
    expect(r.users).toHaveLength(1);
    expect(out.line).not.toMatch(/picture of this repo/);
  });
  it("fails the change when that surface was touched and nobody captured it", async () => {
    const out = await runAcceptance(env({ surfaces: [unstarted], changed: ["app/dashboard/page.tsx"], reports: [], complete: recorder([]).complete }));
    expect(out.stored.status).toBe("judged");
    expect(out.report.report.problems?.length).toBeGreaterThan(0);
  });
  it("judges the captures when the picture matches no changed file, and says that is what it did", async () => {
    const r = recorder([reply([{ ...YES, surface: "dashboard" }])]);
    const shot = artifact({ surface: "dashboard" });
    const out = await runAcceptance(env({ surfaces: [], couldNotPlace: ["dashboard"], changed: ["app/dashboard/page.tsx"], reports: [stored("verifier", [shot])], complete: r.complete }));
    expect(out.stored.status).toBe("judged");
    expect(r.images).toEqual([1]);
    expect(out.line).toContain("looked at what was captured instead");
  });
  it("takes captures that name no surface as one surface of kind other", async () => {
    const r = recorder([reply([{ surface: "what this change shows", kind: "other", accept: true, problems: [] }])]);
    const { surface: _gone, ...shot } = artifact({});
    const out = await runAcceptance(env({ surfaces: [], changed: ["app/dashboard/page.tsx"], reports: [stored("verifier", [shot])], complete: r.complete }));
    expect(out.stored.status).toBe("judged");
    expect(out.stored.result?.surfaces[0]?.surface).toBe("what this change shows");
  });
  it("ignores captures nobody looked at", async () => {
    const shot = artifact({ observed: "not_viewed" });
    const out = await runAcceptance(env({ surfaces: [], changed: ["app/a.tsx"], reports: [stored("verifier", [shot])], complete: recorder([]).complete }));
    expect(out.stored.status).toBe("skipped");
  });
  it("judges on the captures when the picture could not be read, and the line says why", async () => {
    const r = recorder([reply([YES])]);
    const out = await runAcceptance(env({ surfaces: [], pictureUnreadable: true, changed: ["web/settings.html"], complete: r.complete }));
    expect(out.stored.status).toBe("judged");
    expect(out.line).toContain("The picture of this repo could not be read");
  });
});

describe("the judge looks at what was made", () => {
  it("sends the picture as an image and the agreed words as text", async () => {
    const r = recorder([reply([YES])]);
    const out = await runAcceptance(env({ complete: r.complete }));
    expect(out.stored.status).toBe("judged");
    expect(r.images).toEqual([1]);
    expect(r.users[0]).toContain("Add a settings page");
    expect(r.users[0]).toContain("Dark mode");
    expect(r.users[0]).toContain("Keep pages dense.");
    expect(out.report.report.problems).toBeUndefined();
  });
  it("tells the judge what the picture says a surface is, so a capture of the wrong page has something to be checked against", async () => {
    const withEvidence = SURFACES.map((s) => (s.name === "site" ? { ...s, evidence: "web/settings.html is the signed-in settings page; it lists every setting with a toggle." } : s));
    const r = recorder([reply([YES])]);
    const out = await runAcceptance(env({ surfaces: withEvidence, complete: r.complete }));
    expect(out.stored.status).toBe("judged");
    expect(r.users[0]).toContain("What this surface is, from the code: web/settings.html is the signed-in settings page; it lists every setting with a toggle.");
  });
  it("asks nothing about what a surface is when the picture gives no evidence for it", async () => {
    const r = recorder([reply([YES])]);
    const out = await runAcceptance(env({ complete: r.complete }));
    expect(out.stored.status).toBe("judged");
    expect(r.users[0]).not.toContain("What this surface is, from the code:");
  });
  it("sends a terminal's output as text", async () => {
    const r = recorder([reply([{ surface: "cli", kind: "terminal_session", accept: true, problems: [] }])]);
    const log = artifact({ id: "out", kind: "log", file: "out.txt", surface: "cli", route: "tool run" });
    const out = await runAcceptance(env({ changed: ["cmd/main.go"], reports: [stored("verifier", [log])], complete: r.complete }));
    expect(out.stored.status).toBe("judged");
    expect(r.images).toEqual([0]);
    expect(r.users[0]).toContain("bytes of reports/2026-12-08/wi_1/verifier-1/out.txt");
  });
  it("gives the existing output, when one was named, as context", async () => {
    const r = recorder([reply([YES])]);
    const before = artifact({ id: "old", file: "old.png", observed: "informational", surface: "site-before" });
    const now = artifact({ compare: "old" });
    await runAcceptance(env({ reports: [stored("builder", [now, before])], complete: r.complete }));
    expect(r.images).toEqual([2]);
    expect(r.users[0]).toContain("The existing output, for context only");
  });
  it("fails a touched surface nobody captured, without asking the model about it", async () => {
    const r = recorder([]);
    const out = await runAcceptance(env({ reports: [stored("builder", [])], complete: r.complete }));
    expect(r.users).toEqual([]);
    expect(out.stored.status).toBe("judged");
    expect(out.report.report.problems?.[0]).toMatchObject({ blocks: true, next: "retry" });
    expect(out.report.report.problems?.[0]?.what).toContain("Nothing was captured");
  });
  it("judges a touched surface by the captures that were looked at but not tagged to any surface, and tells the judge so", async () => {
    const r = recorder([reply([YES])]);
    const { surface: _gone, ...untagged } = artifact({});
    const out = await runAcceptance(env({ reports: [stored("verifier", [untagged])], complete: r.complete }));
    expect(out.stored.status).toBe("judged");
    expect(r.images).toEqual([1]);
    expect(r.users[0]).toContain("did not say which surface it shows");
    expect(out.report.report.problems).toBeUndefined();
  });
  // Seen on a real run: the builder's one tagged recording was a frozen white screen, and the
  // verifier's good, untagged screenshots were never shown to the judge.
  it("shows the judge the untagged captures too, next to the tagged one", async () => {
    const r = recorder([reply([YES])]);
    const { surface: _gone, ...untagged } = artifact({ id: "loose", file: "loose.png" });
    const out = await runAcceptance(env({ reports: [stored("verifier", [untagged, artifact({ id: "tagged", file: "tagged.png" })])], complete: r.complete }));
    expect(out.stored.status).toBe("judged");
    expect(r.users[0]).toContain("tagged.png");
    expect(r.users[0]).toContain("loose.png");
    expect(r.users[0]).toContain("did not say which surface it shows");
  });
  it("says nothing was captured only when no capture was looked at", async () => {
    const r = recorder([]);
    const { surface: _gone, ...untagged } = artifact({ observed: "not_viewed" });
    const out = await runAcceptance(env({ reports: [stored("verifier", [untagged])], complete: r.complete }));
    expect(r.users).toEqual([]);
    expect(out.report.report.problems?.[0]?.what).toContain("Nothing was captured");
  });
});

describe("a no", () => {
  const sayNo = async (): ReturnType<typeof runAcceptance> => runAcceptance(env({ complete: recorder([reply([NO])]).complete }));

  it("fails the change: each problem is a failed item no role can overrule", async () => {
    const out = await sayNo();
    expect(out.report.report.problems).toHaveLength(1);
    const outcome = judged(verifier(), ["The page lists the settings"], [stored("builder", []), out.report]);
    expect(outcome.verdict).toBe("fail");
    expect(outcome.decision.failed).toHaveLength(1);
    expect(outcome.decision.failed[0]).toMatchObject({ where: "/", files: ["home.png"] });
    expect(outcome.decision.failed[0]!.what).toContain("Half the page is empty");
    // The verifier saying every promise holds changes nothing.
    expect(outcome.decision.verdict).toBe("fail");
  });
  it("shows on the PR's Failed list like any other report's problem", async () => {
    const { promiseOverview } = await import("@bsf/shared");
    const out = await sayNo();
    const overview = promiseOverview([{ role: "verifier", report: verifier().report }, { role: out.report.role, report: out.report.report }]);
    expect(overview.failed).toHaveLength(1);
    expect(overview.failed[0]).toContain("Half the page is empty");
  });
  it("gives the builder an acceptance section, with the capture file, apart from the verifier's findings", async () => {
    const out = await sayNo();
    const outcome = judged(verifier(), ["The page lists the settings"], [out.report]);
    expect(outcome.findings).toEqual([]);
    const section = verifierSection("o/r", outcome);
    expect(section?.acceptance?.items[0]).toMatchObject({ surface: "site", where: "/", what: "Half the page is empty below the form." });
    const doc = gateFailures([], "c1", 1, "2026-12-08T00:00:00Z", { verifier: section }) as { acceptance?: { attempt: number; items: { capture?: { name: string } }[] }; verifier?: Record<string, unknown> };
    expect(doc.acceptance?.attempt).toBe(1);
    expect(doc.verifier).toBeDefined();
    expect(doc.verifier).not.toHaveProperty("acceptance");

    const written: string[] = [];
    const fetched = await withCaptureFiles(
      JSON.stringify(doc),
      "/tmp/gh-aw/agent/bsf/gate-failures/files",
      async (commit, path) => Buffer.from(`${commit}:${path}`),
      (path) => void written.push(path),
    );
    expect(written).toEqual(["/tmp/gh-aw/agent/bsf/gate-failures/files/1-home.png"]);
    const item = (JSON.parse(fetched.text) as { acceptance: { items: { file?: string }[] } }).acceptance.items[0]!;
    expect(item.file).toBe("/tmp/gh-aw/agent/bsf/gate-failures/files/1-home.png");
  });
  it("says so, rather than leaving a gap, when a capture can no longer be fetched", async () => {
    const out = await sayNo();
    const doc = gateFailures([], "c1", 1, "now", { verifier: verifierSection("o/r", judged(verifier(), [], [out.report])) });
    const fetched = await withCaptureFiles(JSON.stringify(doc), "/x/files", async () => null, () => undefined);
    expect(fetched.missed).toEqual(["1-home.png"]);
    expect(fetched.text).toContain("file_missing");
  });
});

describe("the next attempt", () => {
  const first = async (): Promise<StoredAcceptance> => (await runAcceptance(env({ complete: recorder([reply([NO])]).complete }))).stored;

  it("is handed the earlier answer's problems, and passes when each is fixed", async () => {
    const previous = await first();
    expect(earlierFor(previous, "c2").map((e) => e.what)).toEqual(["Half the page is empty below the form."]);
    const r = recorder([reply([YES], [{ what: "Half the page is empty below the form.", status: "fixed" }])]);
    const out = await runAcceptance(env({ commit: "c2", attempt: 2, previous, complete: r.complete }));
    expect(r.users[0]).toContain("Half the page is empty below the form.");
    expect(out.report.report.problems).toBeUndefined();
    expect(judged(verifier(), ["The page lists the settings"], [out.report]).verdict).toBe("pass");
  });
  it("fails again when an earlier problem is still there, even if the judge lists nothing new", async () => {
    const previous = await first();
    const stillThere = reply(
      [{ surface: "site", kind: "web_page", accept: false, problems: [{ what: "A new problem: the button is hidden.", where: "/" }] }],
      [{ what: "Half the page is empty below the form.", status: "still_there" }],
    );
    const out = await runAcceptance(env({ commit: "c2", attempt: 2, previous, complete: recorder([stillThere]).complete }));
    const whats = (out.report.report.problems ?? []).map((p) => p.what);
    expect(whats).toHaveLength(2);
    expect(whats.join(" ")).toContain("button is hidden");
    expect(whats.join(" ")).toContain("Half the page is empty");
    expect(judged(verifier(), [], [out.report]).verdict).toBe("fail");
  });
  it("is asked the same earlier problems again when the same commit is judged again", async () => {
    const previous = await first();
    const again = await runAcceptance(env({ commit: "c2", attempt: 2, previous, complete: recorder([reply([YES], [{ what: "Half the page is empty below the form.", status: "fixed" }])]).complete }));
    expect(earlierFor(again.stored, "c2").map((e) => e.what)).toEqual(["Half the page is empty below the form."]);
  });
  it("refuses an answer that leaves an earlier problem unanswered, then asks again", async () => {
    const previous = await first();
    const r = recorder([reply([YES]), reply([YES], [{ what: "Half the page is empty below the form.", status: "fixed" }])]);
    const out = await runAcceptance(env({ commit: "c2", attempt: 2, previous, complete: r.complete }));
    expect(r.users).toHaveLength(2);
    expect(r.users[1]).toContain("is not answered");
    expect(out.stored.status).toBe("judged");
  });
});

describe("when the judge itself cannot run", () => {
  it("asks 3 times, then records the factory's fault in plain words, never a pass", async () => {
    const r = recorder([
      { text: "", tokensIn: 0, tokensOut: 0, error: "the model API answered HTTP 500" },
      { text: "I think it is fine", tokensIn: 1, tokensOut: 1 },
      { text: "", tokensIn: 0, tokensOut: 0, error: "the model API answered HTTP 500" },
    ]);
    const out = await runAcceptance(env({ complete: r.complete }));
    expect(r.users).toHaveLength(3);
    expect(r.users[1]).toContain("HTTP 500");
    expect(out.stored.status).toBe("fault");
    expect(out.stored.note).toMatch(/^the factory broke: the acceptance check could not run, because /);
    // A fault of the factory's: the PR check names it, and the change is not marked as having a problem.
    expect(out.report.faults).toEqual([out.stored.note]);
    expect(out.report.report.problems).toBeUndefined();
    // The verifier passed it, yet the gate does not: nothing was judged.
    const outcome = judged(verifier(), ["The page lists the settings"], [out.report]);
    expect(outcome.verdict).toBe("pass");
    expect(outcome.acceptanceFault).toBe(out.stored.note);
    const gate = agentGate("success", outcome);
    expect(gate.result).toBe("failure");
    expect(gate.note).toContain("the factory broke");
  });
  it("is a fault when there is no key for the model, and when it could not tell what changed", async () => {
    expect((await runAcceptance(env({ complete: null }))).stored.status).toBe("fault");
    const out = await runAcceptance(env({ changed: null }));
    expect(out.stored.status).toBe("fault");
    expect(out.stored.note).toContain("which files the change touched");
  });
});

describe("the second reader of the verifier's not-affected answers", () => {
  const CHECK_A = "Guardrail check: Sign-up works. Do: Open sign-up. Then this must be true: Welcome page shows.";
  const CHECK_B = "Guardrail check: Export works. Do: Press export. Then this must be true: A file is saved.";
  const answers = [
    { promise: CHECK_A, answer: "not_affected" as const, why: "The change only edits the readme." },
    { promise: CHECK_B, answer: "not_affected" as const, why: "No export code changed." },
    { promise: "The page lists the settings", answer: "holds" as const, seen: "directly" as const, evidence: "opened it and saw the list" },
  ];
  const notAffected = notAffectedOf(answers);
  const opinions = (a: boolean, b: boolean): Completion => ({
    text: JSON.stringify({
      opinions: [
        { check: "Sign-up works", could_affect: a, sentence: "The change edits the sign-up form." },
        { check: "Export works", could_affect: b, sentence: "The change edits the export code." },
      ],
    }),
    tokensIn: 10, tokensOut: 5,
  });
  const quiet = { changed: ["docs/readme.md"], reports: [] as StoredReport[], notAffected, diff: "--- docs/readme.md (modified)\n+hello" };

  it("collects each not-affected guardrail answer once, by the check's name", () => {
    expect(notAffected.map((n) => n.check)).toEqual(["Sign-up works", "Export works"]);
    expect(notAffectedOf([{ promise: "plain", answer: "not_affected", why: "w" }])).toEqual([]);
  });

  it("asks the model once for all of them, and flags only the ones it disagrees with, without stopping the change", async () => {
    const r = recorder([opinions(true, false)]);
    const out = await runAcceptance(env({ ...quiet, complete: r.complete }));
    expect(r.users).toHaveLength(1);
    expect(r.users[0]).toContain("Sign-up works");
    expect(r.users[0]).toContain("Export works");
    expect(r.users[0]).toContain("docs/readme.md");
    expect(out.stored.second_reader?.status).toBe("read");
    expect(out.stored.second_reader?.flags).toEqual([
      "The verifier said this change cannot affect 'Sign-up works'. A second reader disagreed: The change edits the sign-up form. The nightly audit runs this check.",
    ]);
    // The gate: nothing failed, no problem, and the report the verdict reads carries the flag.
    expect(out.stored.status).toBe("skipped");
    expect(out.report.report.problems).toBeUndefined();
    expect(out.report.acceptance?.second_reader?.flags).toHaveLength(1);
    expect(out.line).toContain("disagreed with 1 of 2");
  });

  it("adds no flag when the second reader agrees with every answer", async () => {
    const out = await runAcceptance(env({ ...quiet, complete: recorder([opinions(false, false)]).complete }));
    expect(out.stored.second_reader?.status).toBe("read");
    expect(out.stored.second_reader?.flags).toEqual([]);
    expect(out.line).toContain("agreed with all 2");
  });

  it("is a second call beside the judge's own when surfaces were touched, and the judge's result is unchanged", async () => {
    const r = recorder([reply([YES]), opinions(false, true)]);
    const out = await runAcceptance(env({ notAffected, diff: "d", complete: r.complete }));
    expect(r.users).toHaveLength(2);
    expect(out.stored.status).toBe("judged");
    expect(out.stored.second_reader?.flags).toHaveLength(1);
  });

  it("says the second reader could not be reached, and still lets the change go ahead", async () => {
    const out = await runAcceptance(env({ ...quiet, complete: recorder([null, null, null]).complete }));
    expect(out.stored.second_reader?.status).toBe("unreachable");
    expect(out.stored.second_reader?.flags).toHaveLength(2);
    expect(out.stored.second_reader?.flags[0]).toContain("The second reader could not be reached");
    expect(out.stored.status).toBe("skipped");
    expect(out.report.report.problems).toBeUndefined();
  });

  it("says so too when no model key was given, and does not turn a skipped judge into a fault", async () => {
    const out = await runAcceptance(env({ ...quiet, complete: null }));
    expect(out.stored.second_reader?.status).toBe("unreachable");
    expect(out.stored.status).toBe("skipped");
  });

  it("asks again with what went wrong when the answer does not fit, then gives up as unreachable", async () => {
    const r = recorder([{ text: "no idea", tokensIn: 1, tokensOut: 1 }, { text: "still none", tokensIn: 1, tokensOut: 1 }, { text: "nope", tokensIn: 1, tokensOut: 1 }]);
    const out = await runAcceptance(env({ ...quiet, complete: r.complete }));
    expect(r.users).toHaveLength(3);
    expect(r.users[1]).toContain("was not accepted");
    expect(out.stored.second_reader?.status).toBe("unreachable");
  });

  it("does nothing when the verifier answered nothing not-affected", async () => {
    const r = recorder([]);
    const out = await runAcceptance(env({ ...quiet, notAffected: [], complete: r.complete }));
    expect(r.users).toEqual([]);
    expect(out.stored.second_reader).toBeUndefined();
  });

  it("leaves a passing verdict passing, whatever the second reader says", () => {
    const flagged = stored("acceptance", [], { acceptance: { status: "skipped", commit: "c1", attempt: 1, note: "n", second_reader: { status: "read", asked: notAffected, opinions: [], flags: ["a flag"] } } });
    const v = stored("verifier", [], { report: { schema: "pr-report/2", summary: [], blocks: [], answers: [...answers, { promise: "The page lists the settings", answer: "holds", seen: "directly", evidence: "e" }] } });
    expect(judged(v, ["The page lists the settings", CHECK_A, CHECK_B], [flagged]).verdict).toBe("pass");
  });
});

describe("the diff the second reader is shown", () => {
  it("names each file and says so when a file has no diff", () => {
    const text = diffText([{ filename: "a.ts", status: "modified", patch: "@@ -1 +1 @@\n-a\n+b" }, { filename: "logo.png", status: "added" }]);
    expect(text).toContain("--- a.ts (modified)\n@@ -1 +1 @@");
    expect(text).toContain("--- logo.png (added)\n(no diff is available for this file)");
  });
});
