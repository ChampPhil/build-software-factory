import { describe, it, expect, vi } from "vitest";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Policy } from "../src/lib/types.js";

/** An in-memory data ref, so the whole intake run is exercised, not its pieces. */
const files = new Map<string, string>();
const commits: string[] = [];
vi.mock("../src/lib/store.js", async (orig) => {
  const real = await orig<typeof import("../src/lib/store.js")>();
  class FactoryStore {
    constructor(_gh: unknown, _ref?: string) {}
    data = {
      updateJson: async (p: string, step: (c: unknown) => { next: unknown; result: unknown }) => {
        const r = step(files.has(p) ? JSON.parse(files.get(p)!) : null);
        if (r.next !== null) files.set(p, JSON.stringify(r.next));
        return r.result;
      },
      pin: async () => null,
      read: async (p: string) => files.get(p) ?? null,
      readJson: async (p: string) => (files.has(p) ? (JSON.parse(files.get(p)!) as unknown) : null),
      list: async (prefix = "") => [...files.keys()].filter((k) => k.startsWith(prefix)),
      commitWithRetry: async (build: () => Promise<{ path: string; content: string }[]>, msg: string) => {
        for (const c of await build()) files.set(c.path, c.content);
        commits.push(msg);
        return "sha";
      },
    };
    async get<T>(p: string): Promise<T | null> { return files.has(p) ? (JSON.parse(files.get(p)!) as T) : null; }
    async ledger(now: string) { return (await this.get<unknown>("ledger.json")) ?? real.emptyLedger(now); }
    async put(changes: { path: string; content: string | null }[], msg: string) {
      for (const c of changes) {
        if (c.content === null) files.delete(c.path);
        else files.set(c.path, c.content);
      }
      commits.push(msg);
      return "sha";
    }
  }
  return { ...real, FactoryStore };
});

const { runIntakeCommand, recordIntakeCommand } = await import("../src/commands/intake-run.js");
const { LEDGER, workItemPath } = await import("../src/lib/store.js");

const policy: Policy = {
  schema: "policy/1",
  trust: { associations: ["OWNER", "MEMBER", "COLLABORATOR"], accept_label: "factory:accept", integration_bots: [] },
  paths: { definition: [".factory/definition/**"], guardrails: [".factory/guardrails/**"], tests: ["**/*.test.*"], protected: [".github/workflows/**"] },
  pipelines: { product_work: { may_change: ["code", "tests"] }, gardening: { may_change: ["code", "tests"] }, hardening: { may_change: ["code", "tests", "guardrails:tighten"] }, definition: { may_change: ["definition"], requires: "trusted_human_approval" } },
  tests: { declared_edits: "required" },
  weakening: { requires: "trusted_human_approval", detects: ["rule_removed"] },
};

const posted: { path: string; body: string; labels?: string[] }[] = [];
/** factory-run runs Actions holds queued, by the work item their name carries. */
let runsQueued: string[] = [];
function runEvent(eventName: string, payload: unknown, dispatched: string[], now: string, record: true): Promise<Awaited<ReturnType<typeof recordIntakeCommand>>>;
function runEvent(eventName: string, payload: unknown, dispatched: string[], now: string, record?: false, router?: unknown): ReturnType<typeof runIntakeCommand>;
function runEvent(eventName: string, payload: unknown, dispatched: string[], now: string, record = false, router?: unknown): Promise<unknown> {
  const path = join(mkdtempSync(join(tmpdir(), "bsf-ev-")), "event.json");
  writeFileSync(path, JSON.stringify(payload));
  const gh = {
    repo: "o/r",
    get: async (path: string) =>
      path.includes("/actions/workflows/factory-run.yml/runs?status=queued")
        ? { workflow_runs: runsQueued.map((wi) => ({ display_title: `factory-run ${wi} (attempt 1)` })) }
        : path.includes("/comments?") ? [] : { permission: path.includes("/stranger/") ? "none" : "admin" },
    send: async (_m: string, p: string, b: { body: string; labels?: string[] }) => { posted.push({ path: p, body: b?.body, ...(b?.labels === undefined ? {} : { labels: b.labels }) }); return {}; },
    dispatchWorkflow: async (_w: string, _r: unknown, inputs: Record<string, string>) => { dispatched.push(inputs["work_item"]!); },
    defaultBranch: async () => "main",
  } as never;
  return (record ? recordIntakeCommand : runIntakeCommand)({
    gh, eventName, eventPath: path, now, policy,
    triggers: { issues: true, comments: true, ci_failure_on_main: true, dashboard_dispatch: true },
    maxRuns: 3, runningRuns: 0, setupFinished: true,
    ...(router === undefined ? {} : { router: router as never }),
  });
}

const emptyFactory = () => {
  files.clear(); commits.length = 0; posted.length = 0;
  files.set(LEDGER, JSON.stringify({ schema: "ledger/1", updated_at: "t", open: [], recent: [], merge_queue: [] }));
};

const opened = (body: string, login = "philip", assoc = "OWNER", labels: string[] = []) => ({
  action: "opened",
  issue: { number: 9, title: "CSV export", body, labels: labels.map((name) => ({ name })), user: { login, type: "User" }, author_association: assoc },
});

describe("a request, start to finish", () => {
  it("an issue becomes an item with its goal, to be talked through: nothing runs yet, and the conversation speaks for itself", async () => {
    emptyFactory();
    const dispatched: string[] = [];
    const r = await runEvent("issues", opened("### What do you want?\n\nExport\n\n### Goal\n\nUsers can download a CSV."), dispatched, "2026-11-22T10:00:00Z");
    expect(r.result.decisions[0]!.outcome).toBe("queued");
    const id = [...files.keys()].find((k) => k.startsWith("work-items/"))!;
    expect(JSON.parse(files.get(id)!)).toMatchObject({ pipeline: "product_work", status: "in_conversation", goal: "Users can download a CSV.", source: { ref: "#9" } });
    // factory-talk starts on the same event; intake starts nothing.
    expect(dispatched).toEqual([]);
    expect(posted).toEqual([]);
    expect(r.acknowledged).toEqual([]);
  });

  it("a request from the dashboard's workflow_dispatch becomes a queued item too, with nothing to comment on", async () => {
    emptyFactory();
    const dispatched: string[] = [];
    const r = await runEvent("workflow_dispatch", { inputs: { title: "Add a badge", body: "### Goal\n\nThe README shows a badge." }, sender: { login: "philip", type: "User" } }, dispatched, "2026-11-22T10:00:00Z");
    expect(r.result.decisions[0]!.outcome).toBe("queued");
    expect(dispatched).toHaveLength(1);
    expect(posted).toHaveLength(0);
  });

  it("a tidy form goes to gardening", async () => {
    emptyFactory();
    await runEvent("issues", opened("### What should be tidied?\n\nDates", "philip", "OWNER", ["factory:tidy"]), [], "2026-11-22T10:00:00Z");
    const id = [...files.keys()].find((k) => k.startsWith("work-items/"))!;
    expect(JSON.parse(files.get(id)!).pipeline).toBe("gardening");
  });

  it("an untrusted author waits, is told how to get started, and nothing runs", async () => {
    emptyFactory();
    const dispatched: string[] = [];
    await runEvent("issues", opened("please", "stranger", "NONE"), dispatched, "2026-11-22T10:00:00Z");
    expect(dispatched).toEqual([]);
    expect(posted[0]!.body).toContain("factory:accept");
  });

  it("a question waits for as long as it takes, and a trusted person's reply starts the work again", async () => {
    emptyFactory();
    files.set(LEDGER, JSON.stringify({ schema: "ledger/1", updated_at: "t", open: [{ work_item: "wi_Q", pipeline: "product_work", status: "needs_info", source_ref: "#9", created_at: "2026-11-01T00:00:00Z" }], recent: [], merge_queue: [] }));
    files.set(workItemPath("wi_Q"), JSON.stringify({ schema: "work-item/1", id: "wi_Q", pipeline: "product_work", status: "needs_info", title: "t", body: "Export", runs: [] }));

    // Weeks later, someone chats on the issue without answering: nothing changes, and nothing escalates.
    const dispatched: string[] = [];
    const chat = { action: "created", issue: { number: 9, title: "t", labels: [] }, comment: { id: 1, body: "any news?", user: { login: "stranger", type: "User" }, author_association: "NONE", created_at: "2026-12-20T00:00:00Z" } };
    await runEvent("issue_comment", chat, dispatched, "2026-12-20T00:00:00Z");
    expect(dispatched).toEqual([]);
    expect(JSON.parse(files.get(LEDGER)!).open[0].status).toBe("needs_info");

    const answer = { ...chat, comment: { ...chat.comment, id: 2, body: "The settings page, please.", user: { login: "philip", type: "User" }, author_association: "OWNER", created_at: "2026-12-21T00:00:00Z" } };
    const r = await runEvent("issue_comment", answer, dispatched, "2026-12-21T00:00:00Z");
    expect(r.result.decisions.at(-1)!.outcome).toBe("answers_open_item");
    expect(JSON.parse(files.get(workItemPath("wi_Q"))!)).toMatchObject({ status: "queued" });
    expect(JSON.parse(files.get(workItemPath("wi_Q"))!).body).toContain("The settings page, please.");
    expect(dispatched).toEqual(["wi_Q"]);
    expect(posted.at(-1)!.body).toContain("Read @philip's answer");
  });
});

describe("a comment on a request the factory is holding for a person", () => {
  const held = (kind: string) => {
    emptyFactory();
    files.set(LEDGER, JSON.stringify({ schema: "ledger/1", updated_at: "t", open: [{ work_item: "wi_B", pipeline: "product_work", status: "queued", source_ref: "#9", created_at: "2026-11-01T00:00:00Z" }], recent: [], merge_queue: [] }));
    files.set(workItemPath("wi_B"), JSON.stringify({ schema: "work-item/1", id: "wi_B", pipeline: "product_work", status: "queued", title: "t", body: "Export", runs: [], blocked: { kind, reason: "it needs a decision", action: "say which", since: "2026-11-01T00:00:00Z" } }));
  };
  const comment = (login: string, assoc: string, body = "Use the settings page.") => ({
    action: "created",
    issue: { number: 9, title: "t", labels: [] },
    comment: { id: 5, body, user: { login, type: "User" }, author_association: assoc, created_at: "2026-12-21T00:00:00Z" },
  });

  it("clears a person block, adds the comment to the request and starts the run again", async () => {
    held("person");
    const dispatched: string[] = [];
    await runEvent("issue_comment", comment("philip", "OWNER"), dispatched, "2026-12-21T00:00:00Z");
    const doc = JSON.parse(files.get(workItemPath("wi_B"))!);
    expect(doc.blocked).toBeUndefined();
    expect(doc.status).toBe("queued");
    expect(doc.body).toContain("Use the settings page.");
    expect(dispatched).toEqual(["wi_B"]);
  });

  it("leaves the hold alone for a comment from someone who is not trusted", async () => {
    held("person");
    const dispatched: string[] = [];
    await runEvent("issue_comment", comment("stranger", "NONE"), dispatched, "2026-12-21T00:00:00Z");
    expect(JSON.parse(files.get(workItemPath("wi_B"))!).blocked).toMatchObject({ kind: "person" });
    expect(dispatched).toEqual([]);
  });

  it("does not let a comment clear a hold a comment cannot fix (a setting, a red base, a budget)", async () => {
    for (const kind of ["settings", "base_red", "budget"]) {
      held(kind);
      const dispatched: string[] = [];
      await runEvent("issue_comment", comment("philip", "OWNER"), dispatched, "2026-12-21T00:00:00Z");
      expect(JSON.parse(files.get(workItemPath("wi_B"))!).blocked).toMatchObject({ kind });
      expect(dispatched).toEqual([]);
    }
  });
});

describe("recording an event on its own (fix 4)", () => {
  it("writes the event down and marks the issue queued, deciding nothing", async () => {
    emptyFactory();
    const dispatched: string[] = [];
    const r = await runEvent("issues", opened("### What do you want?\n\nExport"), dispatched, "2026-11-22T10:00:00Z", true);
    expect(r.recorded).toBe(true);
    expect(r.event).not.toBeNull();
    expect([...files.keys()].some((k) => k.startsWith("work-items/"))).toBe(false);
    expect(dispatched).toHaveLength(0);
    expect(posted.map((p) => p.path)).toEqual(["repos/o/r/issues/9/labels"]);
  });

  it("recording twice, then processing, still makes one work item", async () => {
    emptyFactory();
    const ev = opened("### What do you want?\n\nExport");
    await runEvent("issues", ev, [], "2026-11-22T10:00:00Z", true);
    await runEvent("issues", ev, [], "2026-11-22T10:00:00Z", true);
    const dispatched: string[] = [];
    await runEvent("issues", ev, dispatched, "2026-11-22T10:00:00Z");
    expect([...files.keys()].filter((k) => k.startsWith("work-items/"))).toHaveLength(1);
  });
});

describe("the label an issue gets while it waits (D53)", () => {
  it("says queued only for someone the factory trusts", async () => {
    emptyFactory();
    await runEvent("issues", opened("Add a thing", "philip", "OWNER"), [], "2026-11-22T10:00:00Z", true);
    expect(posted.filter((p) => p.path.endsWith("/labels")).map((p) => p.labels)).toEqual([["factory:queued"]]);
  });

  it("says awaiting-maintainer for a stranger, never queued", async () => {
    emptyFactory();
    await runEvent("issues", opened("Add a thing", "stranger", "NONE"), [], "2026-11-22T10:00:00Z", true);
    expect(posted.filter((p) => p.path.endsWith("/labels")).map((p) => p.labels)).toEqual([["factory:awaiting-maintainer"]]);
  });
});

describe("a reply while a request is being talked through", () => {
  const seed = () => {
    emptyFactory();
    files.set(LEDGER, JSON.stringify({ schema: "ledger/1", updated_at: "t", open: [{ work_item: "wi_H", pipeline: "product_work", status: "in_conversation", source_ref: "#9", created_at: "2026-12-04T13:32:00Z" }], recent: [], merge_queue: [] }));
    files.set(workItemPath("wi_H"), JSON.stringify({ schema: "work-item/1", id: "wi_H", pipeline: "product_work", status: "in_conversation", title: "t", body: "Totals", runs: [] }));
  };
  const reply = (id: number, body: string) => ({ action: "created", issue: { number: 9, title: "t", labels: [] }, comment: { id, body, user: { login: "philip", type: "User" }, author_association: "OWNER", created_at: "x" } });

  it("is left to the conversation: no run, no comment", async () => {
    seed();
    const dispatched: string[] = [];
    const posted0 = posted.length;
    const r = await runEvent("issue_comment", reply(3, "Only for invoices still 'sent'."), dispatched, "2026-12-04T13:38:00Z");
    expect(r.result.decisions.at(-1)!.outcome).toBe("conversation_in_progress");
    expect(dispatched).toEqual([]);
    expect(posted.length).toBe(posted0);
  });

  it("leaves a stop said in it to the conversation, so it is said once (harness #50)", async () => {
    seed();
    const posted0 = posted.length;
    let asked = 0;
    const router = { complete: async () => { asked++; return { text: '{"intent":"stop_done","follow_up":""}', tokensIn: 1, tokensOut: 1 }; }, model: "m", context: async () => ({ featureMap: "", history: "" }) };
    const r = await runEvent("issue_comment", reply(4, "Already fixed on my side."), [], "2026-12-04T13:38:00Z", false, router);
    expect(r.result.decisions.at(-1)!.outcome).toBe("conversation_in_progress");
    expect(asked).toBe(0);
    expect(r.stopped ?? []).toEqual([]);
    expect(posted.length).toBe(posted0);
    expect(JSON.parse(files.get(workItemPath("wi_H"))!).status).toBe("in_conversation");
  });
});

describe("an item whose run is already dispatched", () => {
  it("is not dispatched again by the next intake while its run waits to start (#44 on the harness)", async () => {
    emptyFactory();
    files.set(LEDGER, JSON.stringify({ schema: "ledger/1", updated_at: "t", open: [{ work_item: "wi_Q", pipeline: "product_work", status: "queued", source_ref: "#44", created_at: "2026-12-04T14:53:00Z" }], recent: [], merge_queue: [] }));
    files.set(workItemPath("wi_Q"), JSON.stringify({ schema: "work-item/1", id: "wi_Q", pipeline: "product_work", status: "queued", title: "t", body: "b", runs: [] }));
    const other = { action: "opened", issue: { number: 50, title: "[factory] note", body: "x", labels: [], user: { login: "factory-blsh[bot]", type: "Bot" }, author_association: "NONE" }, sender: { login: "factory-blsh[bot]", type: "Bot" } };
    runsQueued = ["wi_Q"];
    try {
      const dispatched: string[] = [];
      await runEvent("issues", other, dispatched, "2026-12-04T14:54:40Z");
      expect(dispatched).toEqual([]);
      runsQueued = [];
      await runEvent("issues", other, dispatched, "2026-12-04T14:54:41Z");
      expect(dispatched).toEqual(["wi_Q"]);
    } finally {
      runsQueued = [];
    }
  });
});

describe("a person's word can end the work", () => {
  const waiting = () => {
    emptyFactory();
    files.set(LEDGER, JSON.stringify({ schema: "ledger/1", updated_at: "t", open: [{ work_item: "wi_S", pipeline: "product_work", status: "needs_info", source_ref: "#9", created_at: "2026-12-01T00:00:00Z" }], recent: [], merge_queue: [] }));
    files.set(workItemPath("wi_S"), JSON.stringify({ schema: "work-item/1", id: "wi_S", pipeline: "product_work", status: "needs_info", title: "README typo", body: "Fix the typo", runs: [] }));
  };
  const runWith = (eventName: string, payload: unknown, dispatched: string[], modelSays: string | null, issueState = "open") => {
    const path = join(mkdtempSync(join(tmpdir(), "bsf-ev-")), "event.json");
    writeFileSync(path, JSON.stringify(payload));
    const sent: { method: string; path: string; body: unknown }[] = [];
    const gh = {
      repo: "o/r",
      get: async (p: string) =>
        p.includes("/actions/") ? { workflow_runs: [] } : /\/issues\/\d+$/.test(p) ? { state: issueState, closed_by: { login: "philip" } } : { permission: "admin" },
      send: async (m: string, p: string, b: { body?: string }) => { sent.push({ method: m, path: p, body: b }); if (b?.body !== undefined) posted.push({ path: p, body: b.body }); return {}; },
      dispatchWorkflow: async (_w: string, _r: unknown, inputs: Record<string, string>) => { dispatched.push(inputs["work_item"]!); },
      defaultBranch: async () => "main",
    } as never;
    const router = {
      complete: async () => (modelSays === null ? { text: "", tokensIn: 0, tokensOut: 0, error: "the model API answered HTTP 529" } : { text: modelSays, tokensIn: 10, tokensOut: 10 }),
      model: "m",
      context: async () => ({ featureMap: "", history: "" }),
    };
    return runIntakeCommand({
      gh, eventName, eventPath: path, now: "2026-12-04T10:00:00Z", policy,
      triggers: { issues: true, comments: true, ci_failure_on_main: true, dashboard_dispatch: true },
      maxRuns: 3, runningRuns: 0, setupFinished: true, router,
    }).then((r) => ({ r, sent }));
  };
  const reply = (body: string) => ({ action: "created", issue: { number: 9, title: "t", labels: [] }, comment: { id: 5, body, user: { login: "philip", type: "User" }, author_association: "OWNER", created_at: "x" } });

  it("'already fixed' stops it: no run, \"Alright, I'll stop here\", the item rejected and the issue closed as done", async () => {
    waiting();
    const dispatched: string[] = [];
    const { r, sent } = await runWith("issue_comment", reply("Already fixed on my side"), dispatched, '{"intent":"stop_done","follow_up":""}');
    expect(dispatched).toEqual([]);
    expect(r.stopped).toEqual(["wi_S"]);
    expect(JSON.parse(files.get(workItemPath("wi_S"))!).status).toBe("rejected");
    expect(posted.some((p) => p.body === "Alright, I'll stop here. Closing this as done.")).toBe(true);
    expect(posted.some((p) => (p.body ?? "").includes("picking this up"))).toBe(false);
    expect(sent.find((s) => s.method === "PATCH" && s.path === "repos/o/r/issues/9")?.body).toEqual({ state: "closed", state_reason: "completed" });
  });

  it("'never mind' closes it as not planned", async () => {
    waiting();
    const { sent } = await runWith("issue_comment", reply("never mind"), [], '{"intent":"stop_unwanted","follow_up":""}');
    expect(sent.find((s) => s.method === "PATCH" && s.path === "repos/o/r/issues/9")?.body).toEqual({ state: "closed", state_reason: "not_planned" });
  });

  it("a real answer goes on, as before", async () => {
    waiting();
    const dispatched: string[] = [];
    await runWith("issue_comment", reply("The settings page."), dispatched, '{"intent":"continue","follow_up":""}');
    expect(dispatched).toEqual(["wi_S"]);
    expect(JSON.parse(files.get(workItemPath("wi_S"))!).status).toBe("queued");
  });

  it("an unclear reply gets one short question back and starts nothing", async () => {
    waiting();
    const dispatched: string[] = [];
    await runWith("issue_comment", reply("hmm, maybe"), dispatched, '{"intent":"unclear","follow_up":"Should I go ahead with the fix, or leave it?"}');
    expect(dispatched).toEqual([]);
    expect(posted.at(-1)!.body).toBe("Should I go ahead with the fix, or leave it?");
    expect(JSON.parse(files.get(workItemPath("wi_S"))!).status).toBe("needs_info");
  });

  it("a model outage never closes a request: the reply is taken as going on", async () => {
    waiting();
    const dispatched: string[] = [];
    await runWith("issue_comment", reply("Already fixed on my side"), dispatched, null);
    expect(dispatched).toEqual(["wi_S"]);
  });

  it("closing the issue stops the work, without closing anything twice", async () => {
    waiting();
    const dispatched: string[] = [];
    const closed = { action: "closed", issue: { number: 9, title: "t", state: "closed", state_reason: "not_planned", labels: [], user: { login: "philip", type: "User" }, author_association: "OWNER" }, sender: { login: "philip", type: "User" } };
    const { r, sent } = await runWith("issues", closed, dispatched, null);
    expect(r.result.decisions[0]!.outcome).toBe("stops_open_item");
    expect(r.stopped).toEqual(["wi_S"]);
    expect(JSON.parse(files.get(workItemPath("wi_S"))!).status).toBe("rejected");
    expect(sent.some((s) => s.method === "PATCH" && s.path === "repos/o/r/issues/9")).toBe(false);
  });

  it("a queued item whose issue was closed is stopped, not started, even when the close was never recorded", async () => {
    emptyFactory();
    files.set(LEDGER, JSON.stringify({ schema: "ledger/1", updated_at: "t", open: [{ work_item: "wi_S", pipeline: "product_work", status: "queued", source_ref: "#9", created_at: "2026-12-01T00:00:00Z" }], recent: [], merge_queue: [] }));
    files.set(workItemPath("wi_S"), JSON.stringify({ schema: "work-item/1", id: "wi_S", pipeline: "product_work", status: "queued", title: "t", body: "b", runs: [] }));
    const dispatched: string[] = [];
    const other = { action: "opened", issue: { number: 50, title: "[factory] note", body: "x", labels: [], user: { login: "factory-blsh[bot]", type: "Bot" }, author_association: "NONE" }, sender: { login: "factory-blsh[bot]", type: "Bot" } };
    const { r } = await runWith("issues", other, dispatched, null, "closed");
    expect(dispatched).toEqual([]);
    expect(r.stopped).toEqual(["wi_S"]);
  });

  it("a merge closing the issue of a change in review is not a stop", async () => {
    emptyFactory();
    files.set(LEDGER, JSON.stringify({ schema: "ledger/1", updated_at: "t", open: [{ work_item: "wi_R", pipeline: "product_work", status: "in_review", source_ref: "#9", pr: 12, created_at: "2026-12-01T00:00:00Z" }], recent: [], merge_queue: [] }));
    files.set(workItemPath("wi_R"), JSON.stringify({ schema: "work-item/1", id: "wi_R", pipeline: "product_work", status: "in_review", title: "t", body: "b", runs: [], pr: 12 }));
    const closed = { action: "closed", issue: { number: 9, title: "t", state: "closed", state_reason: "completed", labels: [], user: { login: "philip", type: "User" }, author_association: "OWNER" }, sender: { login: "philip", type: "User" } };
    const { r } = await runWith("issues", closed, [], null);
    expect(r.result.decisions[0]!.outcome).toBe("ignored_closed_issue");
    expect(JSON.parse(files.get(workItemPath("wi_R"))!).status).toBe("in_review");
  });
});

describe("reading a reply's intent", () => {
  it("takes the model's word only when it is one of the four, and asks back only with a question", async () => {
    const { parseIntent } = await import("../src/commands/stop.js");
    expect(parseIntent('{"intent":"stop_done","follow_up":""}').intent).toBe("stop_done");
    expect(parseIntent('Sure: {"intent":"unclear","follow_up":"Go on or stop?"}')).toEqual({ intent: "unclear", followUp: "Go on or stop?", error: null });
    expect(parseIntent('{"intent":"unclear","follow_up":""}').intent).toBe("continue");
    expect(parseIntent('{"intent":"delete_repo"}').intent).toBe("continue");
    expect(parseIntent("no json").intent).toBe("continue");
  });
});
