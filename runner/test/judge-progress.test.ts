import { describe, expect, it } from "vitest";
import { runAcceptance, type AcceptanceEnv } from "../src/commands/acceptance.js";
import type { Complete, Completion } from "../src/commands/chief-of-staff.js";
import type { StoredReport } from "../src/commands/pr-report.js";
import { agentGate, type VerifierOutcome } from "../src/commands/verdict.js";
import { verdictBody } from "../src/commands/verdict-comment.js";
import { retryComment, type AfterGatesReport } from "../src/commands/run-lifecycle.js";
import { whoSaidNo, whoWords, type StoredAcceptance } from "../src/lib/acceptance.js";
import { finishedProgress, isFinal, judgePath, startedProgress, type JudgeProgress } from "../src/lib/judge-progress.js";
import type { EvidenceArtifact } from "../src/lib/evidence-manifest.js";
import type { Surface } from "../src/lib/surfaces.js";

const site: Surface = { kind: "web_page", name: "site", paths: ["web/**"], start: null, sizes: null };
const artifact = (over: Partial<EvidenceArtifact> = {}): EvidenceArtifact => ({
  id: "home", kind: "screenshot", file: "home.png", commit: "c1", check: null, observed: "holds", route: "/", viewport: "390x844", line: "The home page.", role: "builder", surface: "site", ...over,
});
const builder = (): StoredReport => ({
  role: "builder", attempt: 1, commit: "c1", report: { schema: "pr-report/2", summary: [], blocks: [] }, media_commit: "m1", media_prefix: "reports/wi_1/builder-1",
  inline: {}, problems: [], manifest: { schema: "evidence-manifest/1", artifacts: [artifact()] }, stored_at: "2026-12-08T00:00:00Z",
});
const answer = (accept: boolean): Completion => ({
  text: JSON.stringify({ schema: "acceptance/1", surfaces: [{ surface: "site", kind: "web_page", accept, problems: accept ? [] : [{ what: "The panel stops 15px short of the right edge.", where: "/", file: "home.png" }] }], earlier: [] }),
  tokensIn: 10, tokensOut: 5,
});
const env = (complete: Complete, written: JudgeProgress[]): AcceptanceEnv => ({
  workItem: "wi_1", commit: "c1", attempt: 1, now: "2026-12-08T00:00:00Z", item: { id: "wi_1", goal: "A settings page" }, surfaces: [site], changed: ["web/a.html"],
  reports: [builder()], previous: null, rules: "", promises: [], readMedia: async () => Buffer.from("x"), complete, model: "m",
  progress: { start: startedProgress("wi_1", "c1", 1, "2026-12-08T00:00:00Z"), write: async (p) => void written.push(p), now: () => "2026-12-08T00:00:30Z" },
});

describe("the judge's progress, as it goes", () => {
  it("is written before the question is asked, with what it will look at, and again for each call", async () => {
    const written: JudgeProgress[] = [];
    let seenWhenAsked: JudgeProgress | undefined;
    const complete: Complete = async () => {
      seenWhenAsked = written.at(-1);
      return answer(true);
    };
    await runAcceptance(env(complete, written));
    // The page can show what is being looked at while the model reads: it is on the ref before the answer.
    expect(seenWhenAsked).toMatchObject({ state: "asking", call: { n: 1, of: 3 } });
    expect(seenWhenAsked!.surfaces).toEqual([{ name: "site", kind: "web page", shown: ["home.png"], state: "waiting", problems: [] }]);
    expect(written.every((p) => !isFinal(p))).toBe(true);
  });

  it("says it is asking again, with the try, when the first answer could not be used", async () => {
    const written: JudgeProgress[] = [];
    const answers: (Completion | null)[] = [{ text: "not json", tokensIn: 1, tokensOut: 1 }, answer(true)];
    await runAcceptance(env(async () => answers.shift() ?? null, written));
    expect(written.map((p) => p.call?.n)).toEqual([1, 2]);
  });

  it("does not make the judge fail when a write fails", async () => {
    const e = env(async () => answer(true), []);
    const out = await runAcceptance({ ...e, progress: { ...e.progress!, write: async () => { throw new Error("rate limited"); } } });
    expect(out.stored.status).toBe("judged");
  });

  it("ends with each surface's answer and each problem, from what was stored", async () => {
    const written: JudgeProgress[] = [];
    const out = await runAcceptance(env(async () => answer(false), written));
    const done = finishedProgress(written.at(-1)!, out.stored, "2026-12-08T00:01:00Z");
    expect(done).toMatchObject({ state: "done", ended_at: "2026-12-08T00:01:00Z" });
    expect(done.call).toBeUndefined();
    expect(done.surfaces[0]).toMatchObject({ name: "site", state: "refused", shown: ["home.png"] });
    expect(done.surfaces[0]!.problems[0]).toMatchObject({ what: expect.stringContaining("15px"), file: "home.png" });
    expect(isFinal(done)).toBe(true);
  });

  it("ends a skipped or broken judge with its own plain line", () => {
    const start = startedProgress("wi_1", "c1", 1, "t");
    const skipped: StoredAcceptance = { status: "skipped", commit: "c1", attempt: 1, note: "Nothing here was looked at: x." };
    const fault: StoredAcceptance = { status: "fault", commit: "c1", attempt: 1, note: "the factory broke: the acceptance check could not run, because no key" };
    expect(finishedProgress(start, skipped, "t2")).toMatchObject({ state: "skipped", note: skipped.note });
    expect(finishedProgress(start, fault, "t2")).toMatchObject({ state: "fault", note: fault.note });
  });

  it("keeps one small file per request", () => {
    expect(judgePath("wi_1")).toBe("judge/wi_1.json");
  });
});

const judgedNo = (): StoredAcceptance => ({
  status: "judged", commit: "abcdef1234", attempt: 1,
  result: { schema: "acceptance/1", commit: "abcdef1234", attempt: 1, earlier: [], surfaces: [{ surface: "site", kind: "web_page", accept: false, problems: [{ what: "The panel stops 15px short of the right edge.", where: "/" }] }] },
  captures: [],
});
const finding = { check: "Export keeps currency", expected: "EUR stays EUR", observed: "it became USD" };
const outcome = (findings: VerifierOutcome["findings"], acceptance?: StoredAcceptance): VerifierOutcome => ({ verdict: "fail", findings, stored: null, ...(acceptance === undefined ? {} : { acceptance }) });

describe("the right role is named when a change is turned down", () => {
  it("tells the judge from the verifier from both", () => {
    expect(whoSaidNo(0, judgedNo())).toBe("judge");
    expect(whoSaidNo(2, undefined)).toBe("verifier");
    expect(whoSaidNo(1, judgedNo())).toBe("both");
    expect(whoSaidNo(0, undefined)).toBe("neither");
    expect(whoSaidNo(0, { ...judgedNo(), result: { ...judgedNo().result!, surfaces: [{ surface: "site", kind: "web_page", accept: true, problems: [] }] } })).toBe("neither");
  });
  it("counts a problem the judge says is still there, though no surface was refused", () => {
    const still = { ...judgedNo(), result: { ...judgedNo().result!, surfaces: [], earlier: [{ what: "The panel is cut off.", status: "still_there" as const }] } };
    expect(whoSaidNo(0, still)).toBe("judge");
  });
  it("names each in words a person can read", () => {
    expect(whoWords("judge")).toBe("The acceptance judge");
    expect(whoWords("verifier")).toBe("The verifier");
    expect(whoWords("both")).toBe("The verifier and the acceptance judge");
  });

  it("the gate says the judge when only the judge did, the verifier when only it did, both when both", () => {
    expect(agentGate("success", outcome([], judgedNo())).note).toMatch(/^agent: the acceptance judge looked at what was made/);
    expect(agentGate("success", outcome([finding])).note).toBe("agent: the verifier judged this commit and rejected it (1 finding)");
    expect(agentGate("success", outcome([finding], judgedNo())).note).toMatch(/the verifier rejected this commit, and the acceptance judge also said/);
  });

  it("the comment on the pull request says the judge when only the judge did, and lists what it saw", () => {
    const body = verdictBody("abcdef1234", outcome([], judgedNo()));
    expect(body).toContain("**The acceptance judge said no to `abcdef1`");
    expect(body).not.toContain("The verifier rejected");
    expect(body).toContain("The panel stops 15px short of the right edge.");
    expect(body).toContain("hands these to the builder for its next attempt");
  });
  it("the comment names the verifier alone as before, and both together", () => {
    expect(verdictBody("abcdef1234", outcome([finding]))).toContain("**The verifier rejected `abcdef1` with 1 finding.**");
    const both = verdictBody("abcdef1234", outcome([finding], judgedNo()));
    expect(both).toContain("The verifier and the acceptance judge both said no");
    expect(both).toContain("Export keeps currency");
    expect(both).toContain("15px");
  });

  it("the retry comment names the judge's problems, not only the verifier's", () => {
    const report: AfterGatesReport = { next: "retry", reason: "r", pr: 5, attempt: 2 };
    const text = retryComment(report, 3, { acceptance: { attempt: 1, note: "", files_dir: "", items: [{ surface: "site", what: "The panel stops 15px short of the right edge." }] } } as never);
    expect(text).toContain("The acceptance judge looked at what the change made and would not accept it:");
    expect(text).toContain("15px");
    expect(text).not.toContain("The verifier ran the change");
  });
});
