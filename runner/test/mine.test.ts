import { mkdtempSync, mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it, expect } from "vitest";
import {
  scoreCorrection, redact, parseHits, clusterCorrections, mineCorrections,
  memexAvailable, CORRECTION_THRESHOLD, type Correction,
  proposalsFrom, proposedFix, listSessions, type MineOptions,
} from "../src/commands/mine.js";
import { encodeClaudeProject, encodeCursorProject } from "../src/commands/mine-stores.js";
import { assertValid } from "../src/lib/schema.js";

/**
 * A temporary home with one transcript for `repoName`.
 *
 * The folder name is whatever the encoder produces for that path, so the
 * fixture follows the same rule as a real checkout. `kind` picks Claude's
 * layout or Cursor's.
 */
function fixtureHome(opts: {
  repoName: string;
  kind?: "claude" | "cursor";
  session?: string;
  lines: readonly string[];
}): { repo: string; historyRoots: NonNullable<MineOptions["historyRoots"]> } {
  const home = mkdtempSync(join(tmpdir(), "bsf-mine-"));
  const repo = join(home, "work", opts.repoName);
  mkdirSync(repo, { recursive: true });
  const session = opts.session ?? "11111111-1111-4111-8111-111111111111";
  const body = opts.lines.join("\n") + "\n";
  if ((opts.kind ?? "claude") === "cursor") {
    const dir = join(home, ".cursor", "projects", encodeCursorProject(repo), "agent-transcripts", session);
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, `${session}.jsonl`), body);
  } else {
    const dir = join(home, ".claude", "projects", encodeClaudeProject(repo));
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, `${session}.jsonl`), body);
  }
  return { repo, historyRoots: { home } };
}

function userLine(text: string): string {
  return JSON.stringify({ type: "user", userType: "external", message: { role: "user", content: text } });
}

function assistantLine(text: string): string {
  return JSON.stringify({ type: "assistant", message: { role: "assistant", content: text } });
}

const memexOk = async (args: readonly string[]): Promise<string> => {
  if (args[0] === "--version" || args[0] === "session") return "memex 0.36.0";
  throw new Error(args.join(" "));
};

describe("scoreCorrection", () => {
  const over = (text: string): boolean => scoreCorrection(text).confidence >= CORRECTION_THRESHOLD;

  it("recognises the unambiguous corrections", () => {
    for (const text of [
      "No, don't put the migration in the build script",
      "that's wrong, the dates are in UTC not local time",
      "revert that change to the auth middleware please",
      "you broke the invoice total, it was rounding before",
      "I already told you to use the existing helper",
      "not like that — the hook has to run after render",
      "never commit the generated files",
    ]) {
      expect(over(text), text).toBe(true);
    }
  });

  it("does not fire on someone thinking aloud", () => {
    for (const text of [
      "actually that could work",
      "can you add a CSV export to the invoices page",
      "what does this function do",
      "looks good, ship it",
      "I think the second option is better for our case",
    ]) {
      expect(over(text), text).toBe(false);
    }
  });

  it("treats being told twice as strong, and a bare 'again' as not", () => {
    // Repetition is what makes a correction worth a rule, so "I already told
    // you" stands on its own. "Can you run that again" is a request.
    expect(over("I already told you to use the existing helper")).toBe(true);
    expect(over("can you run that again")).toBe(false);
  });

  it("names the signals it fired on, so a score can be argued with", () => {
    const r = scoreCorrection("No, don't do that — revert it");
    expect(r.signals).toContain("explicit_no");
    expect(r.signals).toContain("undo");
  });

  it("discounts a turn too short to carry a rule", () => {
    expect(scoreCorrection("no stop").confidence).toBeLessThan(
      scoreCorrection("no, stop putting secrets in the config file").confidence,
    );
  });

  it("discounts a very long turn, which is a specification rather than a correction", () => {
    const long = `that's wrong. ${"and here is more detail ".repeat(40)}`;
    const short = "that's wrong, the total should exclude tax";
    expect(scoreCorrection(long).confidence).toBeLessThan(scoreCorrection(short).confidence);
  });
});

describe("redact", () => {
  it("removes tokens and keys of every shape it knows", () => {
    const cases: [string, string][] = [
      ["use ghp_abcdefghijklmnopqrstuvwxyz0123456789", "[github-token]"],
      ["key is sk-abcdefghijklmnopqrstuvwx", "[api-key]"],
      ["AKIAIOSFODNN7EXAMPLE is the id", "[aws-key-id]"],
      ["xoxb-1234567890-abcdefghij", "[slack-token]"],
      ["eyJhbGciOiJIUzI1NiIs.eyJzdWIiOiIxMjM0NTY.SflKxwRJSMeKKF2QT4f", "[jwt]"],
      ["clone https://user:hunter2@github.com/x/y", "[url-with-credentials]"],
    ];
    for (const [input, marker] of cases) {
      const out = redact(input);
      expect(out, input).toContain(marker);
    }
  });

  it("removes a private key block entirely", () => {
    const pem = "-----BEGIN RSA PRIVATE KEY-----\nMIIEoWEwIB\n-----END RSA PRIVATE KEY-----";
    const out = redact(`here it is:\n${pem}`);
    expect(out).toContain("[private-key]");
    expect(out).not.toContain("MIIEoWEwIB");
  });

  it("redacts by the name a value is assigned to, not by how the value looks", () => {
    // The name is the evidence, so the value never needs inspecting — which
    // is what catches a short or oddly-shaped secret.
    const out = redact("set password = correcthorse");
    expect(out).not.toContain("correcthorse");
    expect(out).toContain("[redacted]");
  });

  it("leaves ordinary text alone", () => {
    const text = "the invoice total should exclude tax, and the date is in UTC";
    expect(redact(text)).toBe(text);
  });

  it("masks swearing and slurs, keeping the anger legible", () => {
    const out = redact("stop fucking mocking the database, you keep doing this");
    expect(out).not.toContain("fucking");
    expect(out).toMatch(/\[f\*+\]/);
    expect(out).toContain("stop");
    expect(out).toContain("you keep doing this");
  });

  it("only masks a whole word, not a word that merely contains one", () => {
    // "class" and "assassin" both contain "ass"; neither is the word "ass".
    expect(redact("the class has an assassin subclass")).toBe("the class has an assassin subclass");
  });

  it("masks a slur the same way it masks ordinary profanity", () => {
    const out = redact("don't call it a nigger comment in the code");
    expect(out).not.toContain("nigger");
    expect(out).toMatch(/\[n\*+\]/);
  });

  it("is applied to what is kept, not only to what is printed", async () => {
    // A mined correction is written into the repo's guardrail candidates,
    // committed and pushed. If redaction happened on the way out, the secret
    // would already be in the file.
    const home = fixtureHome({
      repoName: "demo_app",
      lines: [userLine("no, don't hardcode ghp_abcdefghijklmnopqrstuvwxyz0123456789 in the config")],
    });
    const r = await mineCorrections({ ...home, repoPath: home.repo, runMemex: memexOk });
    expect(r.corrections[0]?.text).toContain("[github-token]");
    expect(JSON.stringify(r)).not.toContain("ghp_abcdef");
  });
});

describe("parseHits", () => {
  it("reads JSONL, which is memex's default", () => {
    const out = `{"session_id":"a"}\n{"session_id":"b"}\n`;
    expect(parseHits(out)).toHaveLength(2);
  });

  it("reads a JSON array too", () => {
    expect(parseHits('[{"session_id":"a"}]')).toHaveLength(1);
  });

  it("ignores a progress line among the results", () => {
    const out = `indexing...\n{"session_id":"a"}\nwarning: slow\n`;
    expect(parseHits(out)).toHaveLength(1);
  });

  it("returns nothing for empty or unparseable output", () => {
    expect(parseHits("")).toHaveLength(0);
    expect(parseHits("not json at all")).toHaveLength(0);
  });
});

describe("mineCorrections", () => {
  it("reports memex missing without failing, so setup can continue", async () => {
    const home = fixtureHome({
      repoName: "demo_app",
      lines: [userLine("no, don't do that")],
    });
    const run = async (): Promise<string> => {
      throw new Error("ENOENT");
    };
    const r = await mineCorrections({ ...home, repoPath: home.repo, runMemex: run });
    expect(r.available).toBe(false);
    expect(r.corrections).toHaveLength(0);
    expect(r.note).toContain("not installed");
  });

  it("only keeps the user's own turns", async () => {
    const home = fixtureHome({
      repoName: "demo_app",
      lines: [
        assistantLine("no, don't do that, I already reverted it"),
        userLine("can you add a CSV export"),
      ],
    });
    const r = await mineCorrections({ ...home, repoPath: home.repo, runMemex: memexOk });
    expect(r.corrections).toHaveLength(0);
  });

  it("reads the checkout it was given and not a different one", async () => {
    const home = mkdtempSync(join(tmpdir(), "bsf-mine-"));
    const write = (name: string, text: string): string => {
      const repo = join(home, "work", name);
      mkdirSync(repo, { recursive: true });
      const dir = join(home, ".claude", "projects", encodeClaudeProject(repo));
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, "11111111-1111-4111-8111-111111111111.jsonl"), userLine(text) + "\n");
      return repo;
    };
    const mine = write("demo_app", "no, don't put the migration in the build");
    write("other_app", "no, don't hardcode the API base url");
    const r = await mineCorrections({ repoPath: mine, historyRoots: { home }, runMemex: memexOk });
    expect(r.corrections).toHaveLength(1);
    expect(r.corrections[0]?.text).toContain("migration");
    expect(r.corrections[0]?.text).not.toContain("API base");
  });

  it("asks memex for each session id and still scores the transcript", async () => {
    const home = fixtureHome({
      repoName: "demo_app",
      lines: [userLine("no, don't do that")],
    });
    const seen: string[][] = [];
    const run = async (args: readonly string[]): Promise<string> => {
      seen.push([...args]);
      if (args[0] === "--version" || args[0] === "session") return "memex 0.36.0";
      throw new Error(args.join(" "));
    };
    const r = await mineCorrections({ ...home, repoPath: home.repo, runMemex: run });
    expect(r.searched).toBe(1);
    expect(seen.some((args) => args[0] === "session" && args[1] === "11111111-1111-4111-8111-111111111111")).toBe(true);
    expect(r.corrections).toHaveLength(1);
  });

  it("survives memex failing to read one session", async () => {
    const home = fixtureHome({
      repoName: "demo_app",
      lines: [userLine("no, don't do that")],
    });
    const run = async (args: readonly string[]): Promise<string> => {
      if (args[0] === "--version") return "memex 0.36.0";
      throw new Error("session unreadable");
    };
    const r = await mineCorrections({ ...home, repoPath: home.repo, runMemex: run });
    expect(r.corrections).toHaveLength(1);
  });

  it("does not report the same turn twice", async () => {
    const home = fixtureHome({
      repoName: "demo_app",
      lines: [userLine("no, don't do that")],
    });
    const r = await mineCorrections({ ...home, repoPath: home.repo, runMemex: memexOk });
    expect(r.corrections).toHaveLength(1);
  });

  it("drops turns below the threshold", async () => {
    const home = fixtureHome({
      repoName: "demo_app",
      lines: [userLine("can you add a CSV export")],
    });
    const r = await mineCorrections({ ...home, repoPath: home.repo, runMemex: memexOk });
    expect(r.corrections).toHaveLength(0);
    expect(r.note).toContain("No corrections");
  });
});

describe("clusterCorrections", () => {
  const c = (text: string, confidence = 0.6): Correction => ({
    text, source: "claude", session: "s", at: null, confidence, signals: [],
  });

  it("groups corrections about the same thing", () => {
    const clusters = clusterCorrections([
      c("no, don't put the migration in the build script"),
      c("stop running migration commands during build"),
      c("that's wrong, the dates should be UTC"),
    ]);
    expect(clusters[0]?.occurrences).toBe(2);
    expect(clusters).toHaveLength(2);
  });

  it("puts the repeated theme first, because repetition is the signal", () => {
    // One correction is a preference. The same correction three times is
    // something the user should not have had to say three times.
    const clusters = clusterCorrections([
      c("the dates should be UTC"),
      c("no, don't put the migration in the build script"),
      c("stop running migration during build"),
      c("never run migration commands in build"),
    ]);
    expect(clusters[0]?.occurrences).toBe(3);
  });

  it("names a cluster in the user's own words", () => {
    const clusters = clusterCorrections([c("no, don't hardcode the API base url")]);
    expect(clusters[0]?.theme).toContain("hardcode");
  });

  it("does not let clusters drift through a chain of shared words", () => {
    // Single-link clustering drifts: A shares two words with B, B shares two
    // different words with C, and C lands in A's cluster having nothing to do
    // with it. On a real repository's history that pulled nine unrelated
    // commits into one group, so the match is against the seed, not a growing
    // union.
    const clusters = clusterCorrections([
      c("never hardcode the database migration command"),
      c("the migration command must be behind a flag"),
      c("the flag parsing should use the shared parser"),
      c("the shared parser belongs in the utils module"),
    ]);
    const first = clusters.find((cl) => cl.corrections[0]?.text.includes("hardcode"))!;
    expect(first.corrections.every((x) => x.text.includes("migration"))).toBe(true);
    expect(clusters.length).toBeGreaterThan(1);
  });

  it("ignores a term common to most of the corpus, which distinguishes nothing", () => {
    // Forty "fix: ..." subjects must not collapse on the word "fix". Derived
    // from the corpus rather than a hand list, because the common words
    // differ per repository — "fix" here, "migration" elsewhere.
    const subjects = ["parser", "router", "cache", "logger", "scheduler", "serializer"];
    const items = Array.from({ length: 24 }, (_, i) =>
      c(`handler the ${subjects[i % subjects.length]} ${subjects[(i + 1) % subjects.length]} issue${i}`),
    );
    const clusters = clusterCorrections(items);
    // "handler" is in all 24 and so distinguishes nothing; the subject words
    // are in four each and still do.
    expect(clusters.length).toBeGreaterThan(3);
  });

  it("applies no frequency filter to a small corpus, where the common term is the signal", () => {
    // In four corrections the commonest word is usually what they have in
    // common, so filtering it would destroy the only grouping available.
    const clusters = clusterCorrections([
      c("never run migration during build"),
      c("keep migration out of the build script"),
      c("migration must not be in build"),
    ]);
    expect(clusters[0]?.occurrences).toBe(3);
  });

  it("drops issue and PR references, which group nothing and clutter a name", () => {
    const clusters = clusterCorrections([c("never commit generated files (#12345)")]);
    expect(clusters).toHaveLength(1);
  });

  it("ignores a correction with nothing significant in it", () => {
    expect(clusterCorrections([c("no stop that")])).toHaveLength(0);
  });
});

describe("memexAvailable", () => {
  it("is false when memex is not on the path", async () => {
    expect(await memexAvailable(async () => { throw new Error("ENOENT"); })).toBe(false);
  });
  it("is true when it answers", async () => {
    expect(await memexAvailable(async () => "memex 1.2.3")).toBe(true);
  });
});

describe("proposed guardrails from corrections", () => {
  const cluster = (texts: string[], source = "claude") => ({
    theme: texts[0]!,
    occurrences: texts.length,
    corrections: texts.map((text, i) => ({
      text, source, session: `s${i}`, at: `2026-11-0${i + 1}T00:00:00.000Z`,
      confidence: 0.6, signals: [],
    })),
  });

  it("produces proposals that validate against the schema", () => {
    const cs = proposalsFrom([cluster(["no, don't use any here", "stop using any"])]);
    assertValid("guardrails", { schema: "guardrails/1", guardrails: cs });
    expect(cs[0]?.status).toBe("proposed");
  });

  it("mints an id in the shape the schema pins, and the same problem gets the same id", () => {
    const a = proposalsFrom([cluster(["no, don't use any"])]);
    const b = proposalsFrom([cluster(["no, don't use any"])]);
    expect(a[0]?.id).toMatch(/^[a-z0-9][a-z0-9-]{1,62}$/);
    expect(a[0]?.id).toBe(b[0]?.id);
  });

  it("gives every proposal a distinct id even in one batch", () => {
    const cs = proposalsFrom([cluster(["no, don't use any"]), cluster(["that's wrong, dates are UTC"])]);
    expect(new Set(cs.map((c) => c.id)).size).toBe(2);
  });

  it("points the kind at the strongest fix the correction asks for", () => {
    expect(proposalsFrom([cluster(["stop leaving console.log in the code"])])[0]?.kind).toBe("static");
    expect(proposalsFrom([cluster(["you broke the checkout flow, it does not render"])])[0]?.kind).toBe("runtime");
    expect(proposalsFrom([cluster(["we prefer to ship on Thursdays"])])[0]?.kind).toBe("prose");
  });

  it("records the span and the count the corrections cover, in plain words", () => {
    const c = proposalsFrom([cluster(["no, don't", "stop that", "wrong again"])])[0]!;
    expect(c.why).toContain("3 times");
    expect(c.why).toContain("between 2026-11-01 and 2026-11-03");
  });

  it("proposes the strongest fix the correction points at", () => {
    // Mirrors hardening's ordered check: an API change beats a rule, a rule
    // beats a scenario, and only what none can hold becomes context.
    expect(proposedFix("the function signature should take a type not a string")).toBe("api_change");
    expect(proposedFix("stop leaving console.log in the code")).toBe("static_rule");
    expect(proposedFix("you broke the checkout flow, it does not render")).toBe("verification");
    expect(proposedFix("we prefer to ship on Thursdays")).toBe("context");
  });

  it("treats a prohibition or an obligation as a rule, after the stronger fixes", () => {
    expect(proposedFix("do not patch the strip")).toBe("static_rule");
    expect(proposedFix("the release must include the changelog")).toBe("static_rule");
    expect(proposedFix("don't leave the door open")).toBe("static_rule");
    expect(proposedFix("dont ship a half fix")).toBe("static_rule");
    expect(proposedFix("never write the total twice")).toBe("static_rule");
    expect(proposedFix("always close the file")).toBe("static_rule");
    expect(proposedFix("that call is forbidden")).toBe("static_rule");
    expect(proposedFix("prohibit a second charge")).toBe("static_rule");
    expect(proposedFix("the handler shall not retry")).toBe("static_rule");
    expect(proposedFix("we prefer to ship on Thursdays")).toBe("context");
  });

  it("names no more than three places a proposal came from", () => {
    const c = proposalsFrom([cluster(Array.from({ length: 12 }, (_, i) => `no, don't do ${i}`))])[0]!;
    expect(c.why.match(/from a local chat/g)?.length ?? 0).toBeLessThanOrEqual(3);
    expect(c.why).toContain("12 times");
  });
});

describe("consent before reading", () => {
  it("listing shows the opening line and does not call memex", async () => {
    const home = fixtureHome({
      repoName: "demo_app",
      lines: [userLine("add a CSV export"), userLine("no, don't do that later")],
    });
    let calls = 0;
    const run = async (): Promise<string> => {
      calls++;
      return "";
    };
    const r = await listSessions({ ...home, repoPath: home.repo, runMemex: run });
    expect(r.sessions[0]?.opening).toBe("add a CSV export");
    expect(r.sessions[0]?.opening).not.toContain("later");
    expect(calls).toBe(0);
  });

  it("redacts even the opening line it shows", async () => {
    const home = fixtureHome({
      repoName: "demo_app",
      lines: [userLine("token = ghp_abcdefghijklmnopqrstuvwxyz0123456789")],
    });
    const r = await listSessions({ ...home, repoPath: home.repo });
    expect(r.sessions[0]?.opening).not.toContain("ghp_abcdef");
  });

  it("names the folders it looked in when this checkout has no transcripts", async () => {
    const home = mkdtempSync(join(tmpdir(), "bsf-mine-"));
    const repo = join(home, "work", "empty_repo");
    mkdirSync(repo, { recursive: true });
    const r = await listSessions({ repoPath: repo, historyRoots: { home } });
    expect(r.sessions).toHaveLength(0);
    expect(r.note).toContain(encodeClaudeProject(repo));
    expect(r.note).toContain(encodeCursorProject(repo));
  });

  it("mining skips the sessions the user excluded", async () => {
    const home = mkdtempSync(join(tmpdir(), "bsf-mine-"));
    const repo = join(home, "work", "demo_app");
    mkdirSync(repo, { recursive: true });
    const dir = join(home, ".claude", "projects", encodeClaudeProject(repo));
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "keep.jsonl"), userLine("no, don't do that") + "\n");
    writeFileSync(join(dir, "private.jsonl"), userLine("no, don't do this either") + "\n");
    const r = await mineCorrections({
      repoPath: repo,
      historyRoots: { home },
      runMemex: memexOk,
      excludeSessions: ["private"],
    });
    expect(r.corrections.map((c) => c.session)).toEqual(["keep"]);
  });
});

/**
 * Two different things wear the same clothes. "Use the api client, not fetch"
 * is this codebase's convention and a guardrail here is right. "Stop attaching
 * a screenshot of the title page and calling it proof" is not about this
 * codebase at all — it is a defect in how the factory works, and a local
 * guardrail for it is a private patch for a bug every other factory has.
 *
 * Nothing routes on this yet. Recording it means the question can be asked of
 * history later instead of re-mining it.
 */
describe("whether a correction is about the repo or about the factory", async () => {
  const { correctionTarget } = await import("../src/commands/mine.js");
  const t = (text: string): string => correctionTarget(text).target;

  it("reads a convention as the repo's", () => {
    expect(t("use the api client, not fetch directly")).toBe("repo");
    expect(t("no, put that in src/lib and export it from the index")).toBe("repo");
    expect(t("we say members, not users")).toBe("repo");
    expect(t("stop using any, write the type out")).toBe("repo");
  });

  it("reads a complaint about the machinery as the factory's", () => {
    expect(t("the proof is just a screenshot of the title page again")).toBe("factory");
    expect(t("the verifier should actually click through the app")).toBe("factory");
    expect(t("stop opening PRs with no tests")).toBe("factory");
    expect(t("why did the factory file three items for one issue")).toBe("factory");
    expect(t("the gate passed on console output, which is useless")).toBe("factory");
  });

  it("defaults to the repo, because that is the safe way to be wrong", () => {
    // Misread as a factory defect, a real convention would go unenforced here
    // once anything routes on this.
    expect(t("")).toBe("repo");
    expect(t("that is not what I asked for")).toBe("repo");
  });

  it("says which words decided it, so a person can check the call", () => {
    const { signals, target } = correctionTarget("the hardener keeps writing rules nobody runs");
    expect(target).toBe("factory");
    expect(signals.length).toBeGreaterThan(0);
  });
});

describe("mineCorrections reads what the hook saved", () => {
  const said = (text: string, session = "s1") =>
    JSON.stringify({ at: "2026-12-01T10:00:00Z", agent: "claude-code", session, folder: "/work/r", text });

  function savedFile(lines: readonly string[]): string {
    const dir = mkdtempSync(join(tmpdir(), "bsf-said-"));
    const file = join(dir, "o_r.jsonl");
    writeFileSync(file, lines.join("\n") + "\n");
    return file;
  }

  it("mines a saved message with no session file and no memex", async () => {
    const home = fixtureHome({ repoName: "demo_app", lines: [] });
    const run = async (): Promise<string> => {
      throw new Error("ENOENT");
    };
    const r = await mineCorrections({
      ...home,
      repoPath: home.repo,
      runMemex: run,
      saidFile: savedFile([said("no, don't mock the database"), said("add a spinner to the button")]),
    });
    expect(r.corrections.map((c) => c.text)).toEqual(["no, don't mock the database"]);
    expect(r.corrections[0]?.source).toBe("claude-code");
    expect(r.note).toContain("saved by the correction hook");
  });

  it("counts a message once when it is both saved and in a session file", async () => {
    const home = fixtureHome({ repoName: "demo_app", lines: [userLine("no, don't do that")] });
    const r = await mineCorrections({
      ...home,
      repoPath: home.repo,
      runMemex: memexOk,
      saidFile: savedFile([said("no, don't do that")]),
    });
    expect(r.corrections).toHaveLength(1);
  });

  it("redacts a secret in a saved message", async () => {
    const home = fixtureHome({ repoName: "demo_app", lines: [] });
    const r = await mineCorrections({
      ...home,
      repoPath: home.repo,
      runMemex: memexOk,
      saidFile: savedFile([said("no, don't do that, the key is sk-ant-api03-abcdefghijklmnopqrstuvwxyz")]),
    });
    expect(r.corrections[0]?.text).not.toContain("sk-ant");
  });
});
