import { describe, expect, it } from "vitest";
import { operationNeedsClick, parseChatOperations, type WorkItemDoc } from "@bsf/shared";
import { actionTargets, parseChiefReply, redactOperation } from "../src/chat/chief-of-staff.js";

const WI = "wi_01HZX0000000000000000000AB";
const RUN = "run_01HZX0000000000000000000AB";
const fence = (o: unknown): string => `text\n\`\`\`json\n${JSON.stringify(o)}\n\`\`\``;

describe("what the chief may ask to be done", () => {
  it("keeps a well-formed action and drops one with the wrong shape, naming why", () => {
    const { operations, rejected } = parseChatOperations([
      { op: "merge_pr", pr: 214 },
      { op: "merge_pr", pr: "214" },
      { op: "stop_run", work_item: "not-an-id" },
      { op: "format_disk" },
      { op: "drop_request", work_item: WI, why: "" },
    ]);
    expect(operations).toEqual([{ op: "merge_pr", pr: 214 }]);
    expect(rejected).toHaveLength(4);
    expect(rejected.join(" ")).toContain("not something the chief can do");
  });

  it("keeps at most five actions in one reply", () => {
    const six = Array.from({ length: 6 }, (_, i) => ({ op: "comment", number: i + 1, body: "hi" }));
    const { operations, rejected } = parseChatOperations(six);
    expect(operations).toHaveLength(5);
    expect(rejected.join(" ")).toContain("only the first 5");
  });

  it("makes comments, notes and change requests run by themselves, and everything that cannot be undone wait for a tap", () => {
    const auto = [{ op: "comment", number: 1, body: "x" }, { op: "request_changes", pr: 2, body: "x" }, { op: "steer", run_id: RUN, note: "x" }];
    const tap = [{ op: "approve_pr", pr: 3 }, { op: "merge_pr", pr: 3 }, { op: "stop_run", work_item: WI }, { op: "drop_request", work_item: WI, why: "x" }, { op: "retry_request", work_item: WI }, { op: "resume_request", work_item: WI }, { op: "rerun_checks", work_item: WI }];
    for (const o of parseChatOperations(auto).operations) expect(operationNeedsClick(o)).toBe(false);
    const parsed = parseChatOperations(tap).operations;
    expect(parsed).toHaveLength(5); // the cap
    for (const o of parsed) expect(operationNeedsClick(o)).toBe(true);
  });

  it("reads an operate reply, and tells the person about an action it could not prepare", () => {
    const r = parseChiefReply(fence({ action: "operate", reply: "Merging.", operations: [{ op: "merge_pr", pr: 9 }, { op: "stop_run", work_item: "nope" }] }));
    expect(r.operations).toEqual([{ op: "merge_pr", pr: 9 }]);
    expect(r.reply).toContain("Merging.");
    expect(r.reply).toContain("I could not prepare");
  });

  it("turns the old steer reply into a real action instead of dropping it", () => {
    const r = parseChiefReply(fence({ action: "steer_active_run", run_id: RUN, note: "use the new API", reply: "Sent." }));
    expect(r.operations).toEqual([{ op: "steer", run_id: RUN, note: "use the new API" }]);
  });

  it("removes secrets from what an action carries before it is saved", () => {
    const secret = "sk-ant-api03-supersecretvalue1234567890";
    expect(redactOperation({ op: "comment", number: 1, body: `key ${secret}` }, [secret])).toEqual({ op: "comment", number: 1, body: expect.not.stringContaining(secret) });
    expect(redactOperation({ op: "drop_request", work_item: WI, why: secret }, [secret])).toEqual({ op: "drop_request", work_item: WI, why: expect.not.stringContaining(secret) });
  });

  it("gives the chief short lines to find the right request, without the full text of each", () => {
    const item = { id: WI, title: "Max users cap", pipeline: "product_work", status: "pr_open", pr: 214, issue: null, spec_markdown: "x".repeat(5000), waiting: null, blocked_reason: null } as unknown as WorkItemDoc;
    const t = actionTargets({ open_items: [item], recent_runs: [] });
    expect(t.requests[0]).toEqual({ id: WI, title: "Max users cap", pipeline: "product_work", status: "pr_open", pr: 214 });
    expect(JSON.stringify(t)).not.toContain("xxxx");
  });
});

describe("a chat turn that carries actions and sized proof still validates", () => {
  it("accepts operations on a turn and a size on a result's media", async () => {
    const { assertValid } = await import("../src/lib/schema.js");
    const chat = {
      schema: "chat/1", id: "chat_abcd1234", title: "t", created_at: "2026-12-18T10:00:00.000Z", updated_at: "2026-12-18T10:00:00.000Z", spent_usd: 0,
      turns: [{
        id: "t_1", role: "assistant", actor: "chief-of-staff", at: "2026-12-18T10:00:00.000Z", text: "ok",
        operations: [{ op: "merge_pr", pr: 3, method: "squash" }, { op: "stop_run", work_item: WI }, { op: "steer", run_id: RUN, note: "x" }],
      }, {
        id: "t_2", role: "assistant", actor: "factory-pipeline", at: "2026-12-18T10:00:00.000Z", text: "done",
        pipeline_result: {
          work_item_id: WI, run_id: RUN, pipeline: "product_work", title: "x", outcome: "passed", pr: 3, cost_usd: 1, duration_sec: 5, summary: "s",
          gates: { static: "pass", formal: "pass", prose: "pass", verifier: "pass" },
          media: [{ name: "a.png", kind: "image", path: "runs/x/a.png", role: "builder", size: 1200 }],
        },
      }],
    };
    expect(() => assertValid("chat", chat as never)).not.toThrow();
    const bad = { ...chat, turns: [{ ...chat.turns[0], operations: [{ op: "format_disk" }] }] };
    expect(() => assertValid("chat", bad as never)).toThrow();
  });
});

describe("starting work from the chat", () => {
  it("starts work even when the chief gave no title, naming it from its own first sentence", () => {
    const r = parseChiefReply(fence({ action: "start_gardening", reply: "Starting a gardening run now. It will fix one typo in the README." }));
    expect(r.launch).toMatchObject({ pipeline: "gardening", title: "Starting a gardening run now" });
    expect(r.launch?.spec_markdown).toContain("fix one typo");
  });
  it("keeps the title and brief it was given", () => {
    const r = parseChiefReply(fence({ action: "start_product_work", title: "Add a cap", spec_markdown: "Cap sign-ups.", reply: "ok" }));
    expect(r.launch).toMatchObject({ pipeline: "product_work", title: "Add a cap", spec_markdown: "Cap sign-ups." });
  });
  it("never shows a raw action block when it cannot be used", () => {
    const r = parseChiefReply(fence({ action: "format_disk", reply: "Done." }));
    expect(r.reply).not.toContain("```");
    expect(r.reply).not.toContain("format_disk\"");
    expect(r.reply).toContain("I could not prepare that action");
  });
});
