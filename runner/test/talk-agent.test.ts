import { describe, it, expect } from "vitest";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type Anthropic from "@anthropic-ai/sdk";
import type { GitHub } from "../src/lib/github.js";
import { FactoryStore, LEDGER, emptyLedger, json, workItemPath } from "../src/lib/store.js";
import type { Policy } from "../src/lib/types.js";
import { FACTORY_MARKER, readBrainstorm, render } from "../src/commands/brainstorm.js";
import { agree } from "../src/commands/talk-agree.js";
import { agreeCommand } from "../src/commands/talk-agreement.js";
import { runTalk, type AskModel, type TalkOptions } from "../src/commands/talk-agent.js";
import { PART_LIMIT, TalkComment, renderTalk } from "../src/commands/talk-comment.js";
import { runRepoTool } from "../src/commands/talk-tools.js";
import { fakeDataGitHub } from "./helpers/fake-data-github.js";

const WI = "wi_01ARZ3NDEKTSV4RRFFQ69G5FAV";
const policy = { trust: { associations: ["OWNER", "MEMBER", "COLLABORATOR"], accept_label: "factory:accept" } } as unknown as Policy;

interface Comment {
  id: number;
  body: string;
  created_at?: string;
  user: { login: string };
  author_association: string;
}

/** The data ref, plus one issue with its comments, as the conversation sees them. */
function world() {
  const data = fakeDataGitHub();
  const base = "repos/o/r";
  const comments: Comment[] = [];
  const dispatched: { workflow: string; inputs: Record<string, string> }[] = [];
  const issue = { number: 5, title: "[Feature] Export the report", body: "I want to get the report out.", state: "open", created_at: "2026-12-04T10:00:00Z", user: { login: "philip", type: "User" }, author_association: "OWNER", labels: [] as string[] };
  let nextId = 100;
  let looks = 0;
  const hooks: { onFreshLook?: (n: number) => void } = {};

  const get = async <T>(path: string): Promise<T> => {
    if (path === `${base}/issues/5`) return { ...issue } as T;
    if (path.startsWith(`${base}/issues/5/comments`)) return [...comments] as T;
    if (path.startsWith(`${base}/actions/`)) return { workflow_runs: [] } as T;
    if (path.includes("/collaborators/")) return { permission: "none" } as T;
    return (data.gh as unknown as { get<U>(p: string): Promise<U> }).get<T>(path);
  };
  const send = async <T>(method: string, path: string, body: Record<string, unknown>): Promise<T> => {
    if (method === "POST" && path === `${base}/issues/5/comments`) {
      const c = { id: nextId++, body: String(body["body"]), user: { login: "factory[bot]" }, author_association: "NONE" };
      comments.push(c);
      return { id: c.id } as T;
    }
    const edit = /\/issues\/comments\/(\d+)$/.exec(path);
    if (method === "PATCH" && edit) {
      comments.find((c) => c.id === Number(edit[1]))!.body = String(body["body"]);
      return {} as T;
    }
    if (method === "PATCH" && path === `${base}/issues/5`) {
      Object.assign(issue, body);
      return {} as T;
    }
    if (path.startsWith(`${base}/issues/5/labels`) || path.startsWith(`${base}/actions/`)) return {} as T;
    return (data.gh as unknown as { send<U>(m: string, p: string, b: unknown): Promise<U> }).send<T>(method, path, body);
  };
  const gh = {
    repo: "o/r",
    get,
    send,
    getConditional: async (_path: string, etag?: string) => {
      if (etag === undefined) hooks.onFreshLook?.(++looks);
      return { status: 200, etag: "e", body: [...comments] };
    },
    dispatchWorkflow: async (workflow: string, _ref: string | undefined, inputs: Record<string, string>) => {
      dispatched.push({ workflow, inputs });
    },
  } as unknown as GitHub;

  const person = (body: string, login = "philip", association = "OWNER"): void => {
    comments.push({ id: nextId++, body, user: { login }, author_association: association });
  };
  const seed = async (status = "in_conversation"): Promise<void> => {
    const now = "2026-12-04T10:00:00Z";
    const item = { schema: "work-item/1", id: WI, created_at: now, source: { kind: "issue", ref: "#5", actor: "philip", via: null }, trigger_class: "request", pipeline: "product_work", title: issue.title, status };
    await new FactoryStore(gh).put(
      [
        { path: workItemPath(WI), content: json(item) },
        { path: LEDGER, content: json({ ...emptyLedger(now), open: [{ work_item: WI, pipeline: "product_work", status, source_ref: "#5" }] }) },
      ],
      "seed",
    );
  };
  const item = async (): Promise<{ status: string }> => (await new FactoryStore(gh).get<{ status: string }>(workItemPath(WI), "work-item"))!;
  return { gh, comments, dispatched, issue, person, seed, item, hooks };
}

type Step = { readonly text?: string; readonly tool?: { readonly name: string; readonly input: unknown } };

function scripted(steps: Step[]): { ask: AskModel; requests: Anthropic.MessageStreamParams[] } {
  const requests: Anthropic.MessageStreamParams[] = [];
  let n = 0;
  const ask: AskModel = async (params, hooks) => {
    requests.push(JSON.parse(JSON.stringify(params)) as Anthropic.MessageStreamParams);
    const step = steps[n++];
    if (step === undefined) throw new Error("the model was asked more than the test expected");
    if (step.text !== undefined) hooks.text(step.text);
    const content: unknown[] = [];
    if (step.text !== undefined) content.push({ type: "text", text: step.text });
    if (step.tool !== undefined) content.push({ type: "tool_use", id: `t${n}`, name: step.tool.name, input: step.tool.input });
    return {
      content,
      stop_reason: step.tool === undefined ? "end_turn" : "tool_use",
      usage: { input_tokens: 2000, output_tokens: 300, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 },
    } as unknown as Anthropic.Message;
  };
  return { ask, requests };
}

function options(w: ReturnType<typeof world>, ask: AskModel, over: Partial<TalkOptions> = {}, onSleep?: (elapsed: number) => void): TalkOptions {
  let t = Date.parse("2026-12-04T10:00:05Z");
  const start = t;
  return {
    gh: w.gh, policy, issue: 5, eventName: "issues", ask,
    money: { reserve: async (max) => ({ ok: true, allowanceUsd: max, reason: "held" }) },
    root: process.cwd(), model: "claude-haiku-5-5", effort: "medium", idleMs: 20_000, limitUsd: 1, holder: "9001", maxRuns: 5,
    runningRuns: async () => 0,
    judge: async () => ({ text: '{"ok": true, "reason": ""}', tokensIn: 1, tokensOut: 1 }),
    now: () => new Date(t),
    sleep: async (ms) => {
      t += ms;
      onSleep?.(t - start);
    },
    clock: { now: () => t, later: () => () => {} },
    ...over,
  };
}

const proposal = { build: "A button that downloads the report as CSV.", promises: ["Clicking Download on the report page saves a CSV file of the report."], decisions: ["CSV, not JSON"], left_out: ["Scheduling"] };

describe("the conversation, end to end", () => {
  it("asks, parks when nobody answers, and a reply wakes it with the transcript intact", async () => {
    const w = world();
    await w.seed();
    const first = scripted([{ text: "This is a data export.\n\nCSV or JSON?" }]);
    const parked = await runTalk(options(w, first.ask));
    expect(parked.kind).toBe("parked");
    expect(parked.spentUsd).toBeGreaterThan(0);
    const reply = w.comments.find((c) => c.body.includes("CSV or JSON?") && c.body.includes("bsf:talk-data"))!;
    expect(reply.body).toContain('"state":"done"');
    expect(reply.body).not.toContain("▍");
    let convo = (await readBrainstorm(w.gh, WI))!;
    expect(convo.state).toBe("parked");
    expect(convo.holder).toBeUndefined();
    expect(w.comments.some((c) => c.body.includes("**Now:** Paused"))).toBe(true);

    // Nothing new: another event for the same issue changes nothing.
    w.person("me too!", "stranger", "NONE");
    expect((await runTalk(options(w, scripted([]).ask, { eventName: "issue_comment" }))).kind).toBe("skipped");

    w.person("CSV");
    const second = scripted([{ tool: { name: "propose_promises", input: proposal } }, { text: "Here is what I'd build." }]);
    let agreed = false;
    const done = await runTalk(
      options(w, second.ask, { eventName: "issue_comment" }, () => {
        if (!agreed) {
          agreed = true;
          w.person("/agree");
        }
      }),
    );
    expect(done.kind).toBe("agreed");
    // The earlier question and its answer were in front of the model.
    const sent = JSON.stringify(second.requests[0]!.messages);
    expect(sent).toContain("CSV or JSON?");
    expect(sent).toContain("philip replied:\\nCSV");
    expect(sent).not.toContain("me too!");
    expect((await w.item()).status).toBe("queued");
    expect(w.dispatched).toEqual([{ workflow: "factory-run.yml", inputs: { work_item: WI } }]);
    convo = (await readBrainstorm(w.gh, WI))!;
    expect(convo.agreed).toMatchObject({ version: 1, by: "philip" });
    expect(render(convo)).toContain("What they agreed to (version 1");
    expect(w.comments.some((c) => c.body.includes(`<!-- bsf:summary:${WI}:v1 -->`))).toBe(true);

    // The other listener for the same agreement finds it done.
    expect(await agree({ gh: w.gh, workItem: WI, version: 1, by: "philip", now: "2026-12-04T10:10:00Z" })).toEqual({ kind: "already" });
    expect(w.dispatched).toHaveLength(1);
  });

  it("answers a /retry on an issue with no open request at once, before intake has recorded it", async () => {
    // #120: a /retry after a closed PR waited 84 s for intake to start the
    // conversation again. The reply now comes first; the request is learnt on the way.
    const w = world();
    w.person("/retry");
    const model = scripted([{ text: "Starting again. CSV or JSON?" }]);
    let firstReplyAt: number | null = null;
    let seeded = false;
    const r = await runTalk(
      options(w, model.ask, { eventName: "issue_comment", itemWaitMs: 600_000 }, (elapsed) => {
        if (firstReplyAt === null && w.comments.some((c) => c.body.includes("bsf:talk-data"))) firstReplyAt = elapsed;
        if (elapsed >= 30_000 && !seeded) {
          seeded = true;
          void w.seed();
        }
      }),
    );
    expect(r.kind).not.toBe("skipped");
    expect(firstReplyAt).not.toBeNull();
    expect(firstReplyAt!).toBeLessThan(30_000);
  });

  it("still leaves an ordinary comment on an issue with no open request to intake", async () => {
    const w = world();
    w.person("any update?");
    const r = await runTalk(options(w, scripted([]).ask, { eventName: "issue_comment" }));
    expect(r.kind).toBe("skipped");
  });

  it("shows a reply was read while intake is still recording the request", async () => {
    const w = world();
    const model = scripted([{ text: "CSV or JSON?" }, { text: "CSV it is." }]);
    let seeded = false;
    let shownBeforeRecord = 0;
    const r = await runTalk(
      options(w, model.ask, { itemWaitMs: 600_000 }, (elapsed) => {
        if (elapsed >= 3000 && w.comments.length === 1) w.person("CSV");
        if (elapsed >= 30_000 && !seeded) {
          seeded = true;
          shownBeforeRecord = w.comments.filter((c) => c.body.includes("bsf:talk-data")).length;
          void w.seed();
        }
      }),
    );
    expect(shownBeforeRecord).toBe(2);
    expect(model.requests).toHaveLength(2);
    expect(r.kind).toBe("parked");
    expect((await readBrainstorm(w.gh, WI))!.turns.map((t) => t.who)).toEqual(["factory", "person", "factory"]);
  });

  it("answers a reply that crosses the moment of parking", async () => {
    const w = world();
    await w.seed();
    // The second look without an ETag is the one made while parking.
    w.hooks.onFreshLook = (n) => {
      if (n === 2) w.person("actually, JSON");
    };
    const model = scripted([{ text: "CSV or JSON?" }, { text: "JSON it is." }]);
    const r = await runTalk(options(w, model.ask));
    expect(model.requests).toHaveLength(2);
    expect(r.kind).toBe("parked");
    expect((await readBrainstorm(w.gh, WI))!.turns.map((t) => t.who)).toEqual(["factory", "person", "factory"]);
  });

  it("stops when the person says to", async () => {
    const w = world();
    await w.seed();
    const model = scripted([{ text: "Which report?" }, { tool: { name: "stop_request", input: { kind: "unwanted", reason: "they changed their mind" } } }, { text: "Fine." }]);
    let said = false;
    const r = await runTalk(
      options(w, model.ask, {}, () => {
        if (!said) {
          said = true;
          w.person("never mind");
        }
      }),
    );
    expect(r.kind).toBe("stopped");
    expect((await w.item()).status).toBe("rejected");
    expect(w.issue.state).toBe("closed");
    expect(w.dispatched).toEqual([]);
  });

  it("says why, and holds nothing, when the budget refuses", async () => {
    const w = world();
    await w.seed();
    const r = await runTalk(options(w, scripted([]).ask, { money: { reserve: async () => ({ ok: false, allowanceUsd: 0, reason: "there is $0.00 left" }) } }));
    expect(r).toMatchObject({ kind: "refused", held: false });
    expect(w.comments.some((c) => c.body.includes("there is $0.00 left"))).toBe(true);
  });

  it("leaves alone a request that is not being talked through", async () => {
    const w = world();
    await w.seed("running");
    expect((await runTalk(options(w, scripted([]).ask))).kind).toBe("skipped");
    expect(w.comments).toEqual([]);
  });

  it("names a model failure as the factory's problem and lets /retry carry on", async () => {
    const w = world();
    await w.seed();
    const r = await runTalk(options(w, async () => { throw new Error("overloaded"); }));
    expect(r.kind).toBe("failed");
    expect(w.comments.some((c) => c.body.includes("This is a factory problem"))).toBe(true);
    w.person("/retry");
    const again = await runTalk(options(w, scripted([{ text: "CSV or JSON?" }]).ask, { eventName: "issue_comment" }));
    expect(again.kind).toBe("parked");
  });
});

describe("a plan the person would not follow", () => {
  it("goes back to the model with the reason, once, and the rewritten plan is the one posted", async () => {
    const w = world();
    await w.seed();
    const verdicts = ['{"ok": false, "reason": "it starts from a setting name."}'];
    const judge = async () => ({ text: verdicts.shift() ?? '{"ok": true, "reason": ""}', tokensIn: 1, tokensOut: 1 });
    const model = scripted([
      { tool: { name: "propose_promises", input: { ...proposal, build: "ENABLE_CSV is read and a handler is added." } } },
      { tool: { name: "propose_promises", input: proposal } },
      { text: "Here they are." },
    ]);
    await runTalk(options(w, model.ask, { judge }));
    const posted = w.comments.filter((c) => c.body.includes("bsf:summary:"));
    expect(posted).toHaveLength(1);
    expect(posted[0]!.body).toContain("A button that downloads the report as CSV.");
    expect(posted[0]!.body).not.toContain("ENABLE_CSV");
  });
});

describe("what counts as agreeing", () => {
  it("reads the Agree button's exact command, and nothing else, without a model", () => {
    expect(agreeCommand("/agree")).toEqual({ version: null });
    expect(agreeCommand("/agree v3")).toEqual({ version: 3 });
    expect(agreeCommand("yes")).toBeNull();
    expect(agreeCommand("C:/Program Files/Git/agree v3")).toBeNull();
  });

  /** A conversation whose promises v1 are posted, with the person's reply after them. */
  async function posted(reply: string) {
    const w = world();
    await w.seed();
    await runTalk(options(w, scripted([{ tool: { name: "propose_promises", input: proposal } }, { text: "Here they are." }]).ask));
    w.person(reply);
    w.comments.at(-1)!.created_at = "2026-12-04T11:00:00Z";
    return w;
  }

  it("records an agreement in any words through the model's tool, and code says so (#120's mangled /agree v3)", async () => {
    const w = await posted("C:/Program Files/Git/agree v1");
    const model = scripted([{ tool: { name: "record_agreement", input: { version: 1 } } }]);
    const r = await runTalk(options(w, model.ask, { eventName: "issue_comment" }));
    expect(r.kind).toBe("agreed");
    expect(w.dispatched).toEqual([{ workflow: "factory-run.yml", inputs: { work_item: WI } }]);
    // The sentence about what happened is the code's, written after it happened.
    expect(w.comments.some((c) => c.body.includes("Agreed to v1. The build is starting."))).toBe(true);
    // The model was told what is true before it read the reply.
    expect(JSON.stringify(model.requests[0]!.messages)).toContain("[State: promises v1 were posted at");
  });

  it("refuses an agreement to a version that is not the newest, and tells the model why", async () => {
    const w = await posted("yes, v0 is fine");
    const model = scripted([{ tool: { name: "record_agreement", input: { version: 7 } } }, { text: "The newest is v1; agree to that one?" }]);
    const r = await runTalk(options(w, model.ask, { eventName: "issue_comment" }));
    expect(r.kind).not.toBe("agreed");
    expect(w.dispatched).toEqual([]);
    expect(JSON.stringify(model.requests[1]!.messages)).toContain("Not recorded: That was v7, and the newest is v1.");
  });

  it("refuses an agreement written before the version it agrees to was posted", async () => {
    const w = world();
    await w.seed();
    w.person("/agree");
    // The reply was written at 09:00; the promises are posted at 10:00.
    w.comments.at(-1)!.created_at = "2026-12-04T09:00:00Z";
    await runTalk(options(w, scripted([{ tool: { name: "propose_promises", input: proposal } }, { text: "Here they are." }]).ask));
    expect(w.dispatched).toEqual([]);
  });

  it("never asks the model to agree for the dashboard's button", async () => {
    const w = await posted("/agree");
    const r = await runTalk(options(w, scripted([]).ask, { eventName: "issue_comment" }));
    expect(r.kind).toBe("agreed");
  });
});

describe("a reply on the issue", () => {
  it("is never cut: past one comment it continues in the next", () => {
    const text = Array.from({ length: 3000 }, (_, i) => `line ${i} of a long answer`).join("\n");
    const bodies = renderTalk({ steps: [], text, done: true });
    expect(bodies.length).toBeGreaterThan(1);
    expect(bodies.every((b) => b.length < 65_536 && b.startsWith(FACTORY_MARKER))).toBe(true);
    const shown = bodies.map((b) => b.split("<!-- bsf:talk-text -->\n")[1]!.split("\n<!-- /bsf:talk-text -->")[0]).join("\n");
    expect(shown).toBe(text);
    expect(PART_LIMIT).toBeLessThan(65_536);
  });

  it("folds what it looked at away once the message is done", () => {
    const steps = [{ kind: "tool" as const, text: "Reading `a.ts`" }];
    expect(renderTalk({ steps, text: "Hi", done: false })[0]).toContain("> **Looking**");
    expect(renderTalk({ steps, text: "Hi", done: true })[0]).toContain("<summary>Looked at 1 thing</summary>");
  });

  it("is edited no more than every 1.5 seconds while it is written", async () => {
    let t = 0;
    const writes: number[] = [];
    let queued: (() => void) | null = null;
    const gh = { repo: "o/r", send: async () => { writes.push(t); return { id: 1 }; } } as unknown as GitHub;
    const c = new TalkComment(gh, 5, { now: () => t, later: (fn) => { queued = fn; return () => { queued = null; }; } });
    c.write("a");
    for (let i = 0; i < 20; i++) {
      t += 50;
      c.write("b");
    }
    await Promise.resolve();
    expect(writes.length).toBe(1);
    t = 1600;
    (queued as unknown as () => void)();
    await c.finish();
    expect(writes.length).toBeLessThanOrEqual(3);
  });

  it("cannot forge the factory's markers or notify a team", () => {
    const body = renderTalk({ steps: [], text: "@octocat <!-- bsf:triage --> done", done: true })[0]!;
    expect(body).not.toContain("@octocat");
    expect(body).not.toContain("bsf:triage");
  });
});

describe("what the conversation may read", () => {
  const root = mkdtempSync(join(tmpdir(), "bsf-talk-"));
  mkdirSync(join(root, "src"));
  writeFileSync(join(root, "src", "a.ts"), "export const a = 1;\n");
  writeFileSync(join(root, ".env"), "KEY=abc\n");

  it("reads a file of the repository", () => {
    expect(runRepoTool(root, "read_file", { path: "src/a.ts", from_line: 1, lines: 10 }).content).toContain("export const a");
  });

  it("refuses anything outside it, git's own folder and secrets", () => {
    for (const path of ["../outside.txt", "/etc/passwd", ".env", ".git/config"]) {
      const r = runRepoTool(root, "read_file", { path, from_line: 1, lines: 10 });
      expect(r.isError, path).toBe(true);
      expect(r.content).not.toContain("KEY=abc");
    }
  });
});

describe("the conversation in a terminal", () => {
  it("prints each line once it is whole, and the person's replies", async () => {
    const { conversationFeed } = await import("../src/commands/talk-feed.js");
    const [writing] = renderTalk({ steps: [{ kind: "tool", text: "Reading `a.ts`" }], text: "First line.\nSecond li", done: false });
    const now = conversationFeed([{ id: 1, body: writing! }, { id: 2, body: "CSV", user: { login: "philip", type: "User" } }, { id: 3, body: "<!-- bsf:status:wi -->\nstatus" }]).map((l) => l.text);
    expect(now).toEqual(["  · Reading a.ts", "factory  First line.", "@philip  CSV"]);
    const [done] = renderTalk({ steps: [], text: "First line.\nSecond line.", done: true });
    expect(conversationFeed([{ id: 1, body: done! }]).map((l) => l.text)).toEqual(["factory  First line.", "factory  Second line."]);
  });
});
