import { describe, expect, it } from "vitest";
import type { ChatDoc, InboxEnvelope } from "@bsf/shared";
import { GitHub } from "../src/lib/github.js";
import type { FactoryStore } from "../src/state/store.js";
import { chatLink, findSecretShape, sendToFactory } from "../src/commands/send-to-factory.js";

interface Call { readonly method: string; readonly path: string; readonly body: Record<string, any> }

/** A GitHub that records what was sent and answers just enough for the command. */
class Recorder extends GitHub {
  readonly calls: Call[] = [];
  failDispatch = false;
  private n = 0;
  constructor() {
    super({ repo: "owner/fixture", token: "t" });
  }
  override async get<T>(_path: string): Promise<T> {
    return { default_branch: "main" } as T;
  }
  override async send<T>(method: "POST" | "PATCH" | "PUT" | "DELETE", path: string, body?: unknown): Promise<T> {
    this.calls.push({ method, path, body: (body ?? {}) as Record<string, any> });
    if (this.failDispatch && path.endsWith("/dispatches")) throw new Error("HTTP 403 forbidden");
    return { sha: `sha${++this.n}` } as T;
  }
}

function fakeStore(items: Array<{ title: string; status: string; chat_id: string }> = []): { store: FactoryStore; saved: ChatDoc[] } {
  const saved: ChatDoc[] = [];
  const store = {
    readState: async () => ({ open_items: items }),
    saveChat: async (chat: ChatDoc) => { saved.push(chat); },
  } as unknown as FactoryStore;
  return { store, saved };
}

const base = { title: "Gift wrapping at checkout", specMarkdown: "## Goal\nLet a shopper gift wrap an order.\n\n## How we will know\nThe receipt says gift wrapped.", actor: "ada" };

describe("bsf send-to-factory", () => {
  it("does what Approve & Start does: a chat, an approve message in the inbox, and the chat workflow started", async () => {
    const gh = new Recorder();
    const { store, saved } = fakeStore();
    const res = await sendToFactory({ gh, store, ...base, context: "We chose a flat fee over a percentage." });

    expect(res.status).toBe("sent");
    // The chat shows where the idea came from, then the plan.
    expect(saved).toHaveLength(1);
    const chat = saved[0]!;
    expect(chat.title).toBe("Gift wrapping at checkout");
    expect(chat.turns[0]).toMatchObject({ role: "user", actor: "ada" });
    expect(chat.turns[0]!.text).toContain("We chose a flat fee over a percentage.");
    expect(chat.turns[1]!.proposed_spec).toMatchObject({ pipeline: "product_work", title: base.title, candidates: 1, version: 1 });

    // The inbox message is the one the dashboard writes.
    const blob = gh.calls.find((c) => c.path.endsWith("/git/blobs"))!;
    const envelope = JSON.parse(blob.body["content"]) as InboxEnvelope;
    expect(envelope.kind).toBe("approve");
    if (envelope.kind !== "approve") throw new Error("unreachable");
    expect(envelope.chat_id).toBe(chat.id);
    expect(envelope.spec.spec_markdown).toContain("gift wrap");
    const ref = gh.calls.find((c) => c.path.endsWith("/git/refs"))!;
    expect(ref.body["ref"]).toBe(`refs/factory/inbox/${envelope.id}`);

    // The chat workflow is started on the default branch, in approve mode, for that message.
    const dispatch = gh.calls.find((c) => c.path.endsWith("/actions/workflows/factory-chat.yml/dispatches"))!;
    expect(dispatch.body).toEqual({ ref: "main", inputs: { mode: "approve", chat_id: chat.id, inbox_id: envelope.id } });
    // The message is in the inbox before the workflow looks for it.
    expect(gh.calls.indexOf(ref)).toBeLessThan(gh.calls.indexOf(dispatch));

    if (res.status !== "sent") throw new Error("unreachable");
    expect(res.url).toBe(chatLink(undefined, "owner/fixture", chat.id));
    expect(res.url).toContain("repo=owner%2Ffixture");
  });

  it("asks for two builders only when told to", async () => {
    const { store, saved } = fakeStore();
    await sendToFactory({ gh: new Recorder(), store, ...base, race: true });
    expect(saved[0]!.turns[1]!.proposed_spec?.candidates).toBe(2);
  });

  it("does not send the same open request twice", async () => {
    const gh = new Recorder();
    const { store, saved } = fakeStore([{ title: "gift wrapping at checkout", status: "running", chat_id: "chat_old" }]);
    const res = await sendToFactory({ gh, store, ...base });
    expect(res).toMatchObject({ status: "already", chatId: "chat_old" });
    expect(gh.calls).toHaveLength(0);
    expect(saved).toHaveLength(0);
  });

  it("sends again when the earlier request was stopped", async () => {
    const gh = new Recorder();
    const { store } = fakeStore([{ title: base.title, status: "dropped", chat_id: "chat_old" }]);
    expect((await sendToFactory({ gh, store, ...base })).status).toBe("sent");
  });

  it("refuses a plan that holds a credential, before writing anything", async () => {
    const gh = new Recorder();
    const { store, saved } = fakeStore();
    const key = ["sk", "live", "abcdefgh12345678"].join("_");
    await expect(sendToFactory({ gh, store, ...base, specMarkdown: `Use the key ${key} for tests.` })).rejects.toThrow(/payment key/);
    expect(gh.calls).toHaveLength(0);
    expect(saved).toHaveLength(0);
  });

  it("takes a started-nothing failure back out of the inbox", async () => {
    const gh = new Recorder();
    gh.failDispatch = true;
    const { store } = fakeStore();
    await expect(sendToFactory({ gh, store, ...base })).rejects.toThrow(/403/);
    const made = gh.calls.find((c) => c.path.endsWith("/git/refs"))!.body["ref"] as string;
    const removed = gh.calls.find((c) => c.method === "DELETE")!;
    expect(removed.path).toBe(`repos/owner/fixture/git/refs/${made.replace(/^refs\//, "")}`);
  });

  it("needs a title and a plan", async () => {
    const { store } = fakeStore();
    await expect(sendToFactory({ gh: new Recorder(), store, ...base, title: "  " })).rejects.toThrow(/title/);
    await expect(sendToFactory({ gh: new Recorder(), store, ...base, specMarkdown: "\n" })).rejects.toThrow(/plan is empty/);
  });

  it("knows the shapes of the usual credentials, and lets ordinary text through", () => {
    expect(findSecretShape("-----BEGIN RSA PRIVATE KEY-----")).toBe("a private key");
    expect(findSecretShape(`token ${"ghp_"}${"a".repeat(36)}`)).toBe("a GitHub token");
    expect(findSecretShape("Round money through one helper. See sk-learn docs and the sk_ prefix.")).toBeNull();
  });
});
