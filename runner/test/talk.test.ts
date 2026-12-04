import { describe, it, expect, afterEach } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Server } from "node:http";
import { issueOfWorkItem, keepHeartbeat, talkClient, talkProblems, talkServer, type TalkScope } from "../src/commands/talk.js";

/**
 * The conversation service: the brainstorm agent's only way to GitHub.
 *
 * AWF clears a token after the first process reads it, so the agent's `bsf`
 * never had one and every conversation stopped after its first question. The
 * token now stays on the runner with this service, which runs a conversation
 * command for this work item on this issue, and nothing else.
 */

const scope: TalkScope = { workItem: "wi_A", issue: 7 };

describe("what the service agrees to run", () => {
  it("runs each conversation verb for this item on this issue", () => {
    expect(talkProblems({ argv: ["brainstorm", "say", "wi_A", "--issue", "7", "--text", "Which page?"] }, scope)).toEqual([]);
    expect(talkProblems({ argv: ["brainstorm", "wait", "wi_A", "--issue", "7", "--author", "ann", "--idle", "300"] }, scope)).toEqual([]);
    expect(talkProblems({ argv: ["brainstorm", "frame", "wi_A", "--issue", "7", "--file", "/tmp/f.json", "--question", "Q"], frame: "{}" }, scope)).toEqual([]);
    expect(talkProblems({ argv: ["brainstorm", "close", "wi_A", "--understood", "a calmer home page"] }, scope)).toEqual([]);
    expect(talkProblems({ argv: ["brainstorm", "reject", "wi_A", "--outcome", "duplicate", "--reason", "same as #3", "--duplicate-of", "wi_B"] }, scope)).toEqual([]);
  });

  it("refuses any other command, item, issue or flag", () => {
    expect(talkProblems({ argv: ["budget", "reserve", "--key", "k"] }, scope)[0]).toMatch(/only `bsf brainstorm/);
    expect(talkProblems({ argv: ["brainstorm", "wi_A"] }, scope)[0]).toMatch(/only `bsf brainstorm/);
    expect(talkProblems({ argv: ["brainstorm", "say", "wi_B", "--issue", "7", "--text", "x"] }, scope).join()).toMatch(/about wi_A, not wi_B/);
    expect(talkProblems({ argv: ["brainstorm", "say", "wi_A", "--issue", "8", "--text", "x"] }, scope).join()).toMatch(/on #7, not 8/);
    expect(talkProblems({ argv: ["brainstorm", "say", "wi_A", "--text", "x"] }, scope).join()).toMatch(/on #7, not no issue/);
    expect(talkProblems({ argv: ["brainstorm", "say", "wi_A", "--issue", "7", "--text", "x", "--repo", "other/repo"] }, scope).join()).toMatch(/takes no --repo/);
    expect(talkProblems({ argv: ["brainstorm", "frame", "wi_A", "--issue", "7", "--file", "f", "--question", "Q"] }, scope).join()).toMatch(/content was not sent/);
    expect(talkProblems({ argv: "brainstorm say" as unknown as string[] }, scope)).toEqual(["the request is not a command line"]);
  });

  it("reads the issue from the agent's copy of the work item or the stored one", () => {
    expect(issueOfWorkItem({ source: { issue: 12 } })).toBe(12);
    expect(issueOfWorkItem({ source: { ref: "#12" } })).toBe(12);
    expect(issueOfWorkItem({ source: { issue: null, ref: null } })).toBeNull();
    expect(issueOfWorkItem(null)).toBeNull();
  });
});

describe("the service over its socket", () => {
  let server: Server | null = null;
  let dir: string | null = null;
  afterEach(() => {
    server?.close();
    server = null;
    if (dir !== null) rmSync(dir, { recursive: true, force: true });
    dir = null;
  });

  const socketPath = (): string => {
    if (process.platform === "win32") return `\\\\.\\pipe\\bsf-talk-test-${process.pid}-${Date.now()}`;
    dir = mkdtempSync(join(tmpdir(), "bsf-talk-"));
    return join(dir, "talk.sock");
  };

  it("runs an allowed command on the runner and returns what it printed", async () => {
    const socket = socketPath();
    const ran: string[][] = [];
    server = await talkServer({
      socket,
      scope,
      run: async (argv) => {
        ran.push([...argv]);
        return { code: 0, stdout: "asked on #7 (comment 1)\n", stderr: "" };
      },
    });
    const r = await talkClient(socket, { argv: ["brainstorm", "say", "wi_A", "--issue", "7", "--text", "Which page?"] });
    expect(r).toEqual({ code: 0, stdout: "asked on #7 (comment 1)\n", stderr: "" });
    expect(ran).toEqual([["brainstorm", "say", "wi_A", "--issue", "7", "--text", "Which page?"]]);
  });

  it("refuses without running anything", async () => {
    const socket = socketPath();
    let ran = 0;
    server = await talkServer({ socket, scope, run: async () => ((ran += 1), { code: 0, stdout: "", stderr: "" }) });
    const r = await talkClient(socket, { argv: ["brainstorm", "say", "wi_A", "--issue", "99", "--text", "x"] });
    expect(r.code).toBe(2);
    expect(r.stderr).toMatch(/on #7, not 99/);
    expect(ran).toBe(0);
  });

  it("writes the frame on the runner and points the command at that copy", async () => {
    const socket = socketPath();
    let seen: { readonly file: string; readonly text: string } | null = null;
    server = await talkServer({
      socket,
      scope,
      run: async (argv) => {
        const file = argv[argv.indexOf("--file") + 1]!;
        const { readFileSync } = await import("node:fs");
        seen = { file, text: readFileSync(file, "utf8") };
        return { code: 0, stdout: "framed\n", stderr: "" };
      },
    });
    const r = await talkClient(socket, {
      argv: ["brainstorm", "frame", "wi_A", "--issue", "7", "--file", "/agent/chosen/path.json", "--question", "Q"],
      frame: '{"terms":[]}',
    });
    expect(r.code).toBe(0);
    expect(seen!.file).not.toBe("/agent/chosen/path.json");
    expect(seen!.text).toBe('{"terms":[]}');
  });

  it("holds a long wait open without timing out", async () => {
    const socket = socketPath();
    server = await talkServer({
      socket,
      scope,
      run: () => new Promise((r) => setTimeout(() => r({ code: 0, stdout: "answer from ann:\nthe pricing page\n", stderr: "" }), 1500)),
    });
    const r = await talkClient(socket, { argv: ["brainstorm", "wait", "wi_A", "--issue", "7", "--author", "ann"] });
    expect(r.stdout).toMatch(/the pricing page/);
  });
});

describe("the service keeps the conversation's heartbeat", () => {
  const at = (iso: string) => () => new Date(iso);

  it("beats when the last beat is older than half the stale limit", async () => {
    const beats: string[] = [];
    const k = keepHeartbeat({
      read: async () => ({ heartbeat_at: "2026-12-04T05:00:00.000Z" }),
      beat: async (now) => void beats.push(now),
      staleMs: 90_000,
      now: at("2026-12-04T05:01:00.000Z"),
      everyMs: 3_600_000,
    });
    expect(await k.tick()).toBe(true);
    expect(beats).toEqual(["2026-12-04T05:01:00.000Z"]);
    k.stop();
  });

  it("writes nothing while the beat is fresh, before anything was said, or once the conversation closed", async () => {
    let writes = 0;
    const beat = async () => void (writes += 1);
    const fresh = keepHeartbeat({ read: async () => ({ heartbeat_at: "2026-12-04T05:00:30.000Z" }), beat, staleMs: 90_000, now: at("2026-12-04T05:01:00.000Z"), everyMs: 3_600_000 });
    const none = keepHeartbeat({ read: async () => null, beat, staleMs: 90_000, now: at("2026-12-04T05:01:00.000Z"), everyMs: 3_600_000 });
    const closed = keepHeartbeat({ read: async () => ({ closed_at: "2026-12-04T05:00:00.000Z" }), beat, staleMs: 90_000, now: at("2026-12-04T06:00:00.000Z"), everyMs: 3_600_000 });
    expect([await fresh.tick(), await none.tick(), await closed.tick(), await closed.tick()]).toEqual([false, false, false, false]);
    expect(writes).toBe(0);
    for (const k of [fresh, none, closed]) k.stop();
  });
});

describe("a person saying stop in the conversation", () => {
  const scope: TalkScope = { workItem: "wi_A", issue: 7 };
  it("lets the agent stop its own work item, and only that", () => {
    expect(talkProblems({ argv: ["brainstorm", "stop", "wi_A", "--why", "done"] }, scope)).toEqual([]);
    expect(talkProblems({ argv: ["brainstorm", "stop", "wi_B", "--why", "done"] }, scope).join(" ")).toMatch(/about wi_A/);
    expect(talkProblems({ argv: ["brainstorm", "stop", "wi_A", "--why", "done", "--issue", "8"] }, scope).join(" ")).toMatch(/takes no --issue/);
  });
});

describe("dropping the item a run is working on, from that run", () => {
  it("leaves the run doing the dropping alone", async () => {
    const files = new Map<string, string>([
      ["ledger.json", JSON.stringify({ schema: "ledger/1", updated_at: "t", open: [{ work_item: "wi_A", pipeline: "product_work", status: "running", source_ref: "#7", created_at: "2026-12-04T00:00:00Z" }], recent: [], merge_queue: [] })],
      ["work-items/wi_A.json", JSON.stringify({ schema: "work-item/1", id: "wi_A", pipeline: "product_work", status: "running", title: "t", body: "b", runs: ["run_1"] })],
      ["live/run_1.json", JSON.stringify({ schema: "live/1", run: "run_1", work_item: "wi_A", actions_run: 555 })],
    ]);
    const { FactoryStore } = await import("../src/lib/store.js");
    const { DataRefStore } = await import("../src/lib/dataref.js");
    const ds = DataRefStore.prototype as unknown as Record<string, unknown>;
    const fs0 = FactoryStore.prototype as unknown as Record<string, unknown>;
    const saved = { read: ds["read"], readJson: ds["readJson"], put: fs0["put"], get: fs0["get"], ledger: fs0["ledger"] };
    ds["read"] = async (p: string) => files.get(p) ?? null;
    ds["readJson"] = async (p: string): Promise<unknown> => (files.has(p) ? (JSON.parse(files.get(p)!) as unknown) : null);
    fs0["get"] = async (p: string): Promise<unknown> => (files.has(p) ? (JSON.parse(files.get(p)!) as unknown) : null);
    fs0["ledger"] = async (): Promise<unknown> => JSON.parse(files.get("ledger.json")!) as unknown;
    fs0["put"] = async () => "sha";
    const cancelled: string[] = [];
    const gh = { repo: "o/r", get: async () => ({}), send: async (_m: string, p: string) => { if (p.endsWith("/cancel")) cancelled.push(p); return {}; } } as never;
    try {
      const { dropItems } = await import("../src/commands/run-lifecycle.js");
      await dropItems({ gh, ids: ["wi_A"], why: "they said stop", now: "2026-12-04T00:00:00Z", keepRun: 555 });
      expect(cancelled).toEqual([]);
      await dropItems({ gh, ids: ["wi_A"], why: "they said stop", now: "2026-12-04T00:00:00Z" });
      expect(cancelled).toEqual(["repos/o/r/actions/runs/555/cancel"]);
    } finally {
      Object.assign(ds, { read: saved.read, readJson: saved.readJson });
      Object.assign(fs0, { put: saved.put, get: saved.get, ledger: saved.ledger });
    }
  });
});

describe("a stopped conversation settles nothing (harness #50)", () => {
  it("goes on to the spec only while the item is still the factory's", async () => {
    const { conversationSettled } = await import("../src/commands/brainstorm.js");
    const closed = { schema: "brainstorm/1", work_item: "wi_X", turns: [], understood: "Stopped: the person said it is already done.", open: [], closed_at: "2026-12-04T17:08:39Z" } as never;
    expect(conversationSettled("needs_info", closed)).toBe(true);
    expect(conversationSettled("rejected", closed)).toBe(false);
    expect(conversationSettled("closed", closed)).toBe(false);
    expect(conversationSettled("needs_info", null)).toBe(false);
  });

  it("says it stopped once, even when two stoppers race", async () => {
    const { sayStopped } = await import("../src/commands/stop.js");
    const comments: { id: number; body: string }[] = [];
    const gh = {
      repo: "o/r",
      get: async () => comments,
      send: async (m: string, _p: string, b: { body?: string }) => {
        if (m === "POST") { const c = { id: comments.length + 1, body: b.body ?? "" }; comments.push(c); return c; }
        return {};
      },
    } as never;
    await sayStopped(gh, 50, "done");
    await sayStopped(gh, 50, "done");
    expect(comments.map((c) => c.body)).toEqual(["Alright, I'll stop here. Closing this as done."]);
  });
});
