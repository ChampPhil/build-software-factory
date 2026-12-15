import { existsSync, mkdirSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import {
  formatSpecBlock,
  parseSlashCommand,
  type ChatDoc,
  type ChatTurn,
  type InboxEnvelope,
  type Pipeline,
  type ProposedSpec,
  type WorkItemDoc,
} from "@bsf/shared";
import { ulid } from "../lib/ids.js";
import type { GitHub } from "../lib/github.js";
import { startAnthropicProxy } from "../proxy/anthropic-proxy.js";
import { runAgentSession } from "../isolate/agent-runner.js";
import { deleteInboxRef, LivePublisher, pollInboxEnvelopes } from "../live/live-publisher.js";
import { FactoryStore, loadFactoryConfig } from "../state/store.js";

export interface ChatRunOptions {
  readonly gh: GitHub;
  readonly repoDir: string;
  readonly mode: "warm" | "turn" | "approve";
  readonly chatId?: string;
  readonly inboxId?: string;
  readonly issueNumber?: number;
  readonly actor: string;
  readonly messageText?: string;
  readonly anthropicApiKey?: string;
  readonly actionsRunId?: number | null;
}

function loadChiefPrompt(repoDir: string): string {
  for (const p of [join(repoDir, ".factory", "prompts", "chief-of-staff.md"), join(repoDir, "templates", "prompts", "chief-of-staff.md")]) {
    if (existsSync(p)) return readFileSync(p, "utf8").trim();
  }
  return "You are the Software Factory Chief of Staff. Answer questions plainly, propose specs for work, or delegate directly when asked.";
}

export async function launchWorkItemFromSpec(opts: {
  readonly gh: GitHub;
  readonly store: FactoryStore;
  readonly chat: ChatDoc;
  readonly spec: ProposedSpec;
  readonly actor: string;
}): Promise<WorkItemDoc> {
  const now = new Date().toISOString();
  const id = `wi_${ulid()}`;
  let issueNum = opts.chat.issue ?? null;
  if (issueNum === null) {
    try {
      const created = await opts.gh.send<{ number: number }>("POST", `repos/${opts.gh.repo}/issues`, {
        title: opts.spec.title, body: formatSpecBlock(id, opts.spec),
      });
      issueNum = created.number;
    } catch { /* non-fatal */ }
  }
  const item: WorkItemDoc = {
    schema: "work-item/2", id, pipeline: opts.spec.pipeline, status: "queued", title: opts.spec.title,
    chat_id: opts.chat.id, issue: issueNum, pr: null, branch: null, spec_markdown: opts.spec.spec_markdown,
    spec_version: opts.spec.version, candidates: opts.spec.candidates ?? 1, agreed_at: now, attempts: 0,
    spent_usd: 0, blocked_reason: null, waiting: null, created_at: now, updated_at: now,
  };
  await opts.store.saveWorkAndRun(item);
  const repoInfo = await opts.gh.get<{ default_branch: string }>(`repos/${opts.gh.repo}`);
  await opts.gh.send("POST", `repos/${opts.gh.repo}/actions/workflows/factory-work.yml/dispatches`, {
    ref: repoInfo.default_branch,
    inputs: { work_item: item.id, pipeline: item.pipeline, mode: item.candidates === 2 ? "tournament" : "standard" },
  });
  const launchTurn: ChatTurn = {
    id: `t_${ulid()}`, role: "assistant", actor: "chief-of-staff", at: now,
    text: `Started **${item.title}** on the **${item.pipeline.replace("_", " ")}** pipeline${item.candidates === 2 ? " (Best-of-2 Tournament)" : ""}.`,
    launched_work_item: item.id,
  };
  await opts.store.saveChat({ ...opts.chat, issue: issueNum, updated_at: now, turns: [...opts.chat.turns, launchTurn] });
  return item;
}

interface ParsedChiefAction {
  readonly reply: string;
  readonly proposed_spec?: ProposedSpec;
  readonly launch?: { readonly pipeline: Pipeline; readonly title: string; readonly spec_markdown: string; readonly candidates?: 1 | 2 };
  readonly steer?: { readonly run_id: string; readonly note: string };
}

export function parseChiefReply(rawText: string): ParsedChiefAction {
  const fenced = /```json\s*([\s\S]*?)```/i.exec(rawText);
  if (fenced?.[1]) {
    try {
      const obj = JSON.parse(fenced[1]) as Record<string, unknown>;
      const reply = typeof obj["reply"] === "string" ? obj["reply"] : rawText.replace(fenced[0], "").trim();
      const action = obj["action"];
      if (action === "propose_spec" && typeof obj["title"] === "string" && typeof obj["spec_markdown"] === "string") {
        return {
          reply,
          proposed_spec: {
            version: Number(obj["version"] ?? 1),
            pipeline: (obj["pipeline"] as Pipeline) ?? "product_work",
            title: obj["title"],
            spec_markdown: obj["spec_markdown"],
            candidates: obj["candidates"] === 2 ? 2 : 1,
          },
        };
      }
      if (typeof action === "string" && action.startsWith("start_") && typeof obj["title"] === "string") {
        const map: Record<string, Pipeline> = {
          start_product_work: "product_work", start_gardening: "gardening", start_hardening: "hardening",
          start_conflict_fix: "conflict", start_definition_change: "definition",
        };
        return {
          reply,
          launch: {
            pipeline: map[action] ?? "product_work",
            title: obj["title"],
            spec_markdown: typeof obj["spec_markdown"] === "string" ? obj["spec_markdown"] : obj["title"],
            candidates: obj["candidates"] === 2 ? 2 : 1,
          },
        };
      }
      if (action === "steer_active_run" && typeof obj["run_id"] === "string" && typeof obj["note"] === "string") {
        return { reply, steer: { run_id: obj["run_id"], note: obj["note"] } };
      }
    } catch { /* plain markdown */ }
  }
  return { reply: rawText.trim() || "I checked the repository and factory state." };
}

async function handleChatTurn(opts: {
  readonly gh: GitHub; readonly store: FactoryStore; readonly repoDir: string;
  readonly chatId: string; readonly actor: string; readonly text: string;
  readonly title?: string; readonly issue?: number | null;
  readonly anthropicApiKey: string; readonly live: LivePublisher;
}): Promise<ChatDoc> {
  const config = loadFactoryConfig(opts.repoDir);
  const now = new Date().toISOString();
  const existing = await opts.store.readChat(opts.chatId);
  const chat: ChatDoc = existing ?? {
    schema: "chat/1", id: opts.chatId, title: opts.title ?? opts.text.slice(0, 72).trim(),
    issue: opts.issue ?? null, created_at: now, updated_at: now, spent_usd: 0, turns: [],
  };

  const slash = parseSlashCommand(opts.text);
  if (slash?.kind === "approve") {
    const lastSpec = [...chat.turns].reverse().find((t) => t.proposed_spec !== undefined)?.proposed_spec;
    if (lastSpec) {
      await launchWorkItemFromSpec({ gh: opts.gh, store: opts.store, chat, spec: slash.candidates ? { ...lastSpec, candidates: slash.candidates } : lastSpec, actor: opts.actor });
      return (await opts.store.readChat(chat.id)) ?? chat;
    }
  }

  const userTurn: ChatTurn = { id: `t_${ulid()}`, role: "user", actor: opts.actor, at: now, text: opts.text };
  const withUser: ChatDoc = { ...chat, updated_at: now, turns: [...chat.turns, userTurn] };
  await opts.store.saveChat(withUser);

  const remainingUsd = Math.max(0.05, config.limits.chat_thread_usd - chat.spent_usd);
  const scratchDir = join(tmpdir(), `bsf-chat-${chat.id}-${Date.now().toString(36)}`);
  const homeDir = join(scratchDir, "home");
  const outDir = join(scratchDir, "out");
  mkdirSync(homeDir, { recursive: true });
  mkdirSync(outDir, { recursive: true });

  opts.live.setStage("Chief of Staff thinking…");
  await opts.live.flush();

  const proxy = await startAnthropicProxy({
    realApiKey: opts.anthropicApiKey, role: "chief_of_staff", budgetUsd: remainingUsd,
    onLiveEvent: (ev, s) => opts.live.pushLine(ev, chat.spent_usd + s),
  });

  try {
    const history = withUser.turns.map((t) => `${t.role === "user" ? `User (${t.actor})` : "Chief of Staff"}:\n${t.text}`).join("\n\n---\n\n");
    const state = await opts.store.readState();
    const prompt = [
      "## Current Factory State Summary",
      "```json", JSON.stringify({ metrics: state.metrics, open_items: state.open_items.slice(0, 10), recent_runs: state.recent_runs.slice(0, 10) }, null, 2), "```",
      "", "## Conversation", history,
    ].join("\n");

    const run = await runAgentSession({
      role: "chief_of_staff", model: config.models.chief_of_staff, prompt, systemPrompt: loadChiefPrompt(opts.repoDir),
      workspaceDir: opts.repoDir, homeDir, outDir, proxyUrl: proxy.url, proxyToken: proxy.token,
      readOnly: true, timeoutMs: 180_000, forbiddenSecrets: [opts.anthropicApiKey],
    });

    const parsed = parseChiefReply(run.finalText);
    const turnSpent = proxy.spentUsd();
    await opts.store.recordSpend(turnSpent);

    const pills = opts.live.snapshot().tool_pills;
    const assistantTurn: ChatTurn = {
      id: `t_${ulid()}`, role: "assistant", actor: "chief-of-staff", at: new Date().toISOString(), text: parsed.reply,
      ...(pills && pills.length > 0 ? { tool_summary: pills } : {}),
      ...(parsed.proposed_spec ? { proposed_spec: parsed.proposed_spec } : {}),
    };

    const nextChat: ChatDoc = {
      ...withUser, updated_at: assistantTurn.at,
      spent_usd: Math.round((withUser.spent_usd + turnSpent) * 100) / 100,
      turns: [...withUser.turns, assistantTurn],
    };
    await opts.store.saveChat(nextChat);

    if (parsed.launch) {
      await launchWorkItemFromSpec({
        gh: opts.gh, store: opts.store, chat: nextChat, actor: opts.actor,
        spec: { version: 1, pipeline: parsed.launch.pipeline, title: parsed.launch.title, spec_markdown: parsed.launch.spec_markdown, ...(parsed.launch.candidates ? { candidates: parsed.launch.candidates } : {}) },
      });
    }
    if (nextChat.issue) {
      await opts.gh.send("POST", `repos/${opts.gh.repo}/issues/${nextChat.issue}/comments`, { body: parsed.reply }).catch(() => undefined);
    }
    return nextChat;
  } finally {
    await proxy.close();
    rmSync(scratchDir, { recursive: true, force: true });
  }
}

export async function runChiefOfStaff(opts: ChatRunOptions): Promise<void> {
  const store = new FactoryStore(opts.gh);
  const config = loadFactoryConfig(opts.repoDir);

  if (opts.mode === "approve") {
    const envelopes = await pollInboxEnvelopes(opts.gh);
    const match = envelopes.find((e) => e.envelope.kind === "approve" && (!opts.inboxId || e.envelope.id === opts.inboxId));
    if (!match || match.envelope.kind !== "approve") return;
    const chat = (await store.readChat(match.envelope.chat_id)) ?? {
      schema: "chat/1", id: match.envelope.chat_id, title: match.envelope.spec.title,
      created_at: new Date().toISOString(), updated_at: new Date().toISOString(), spent_usd: 0, turns: [],
    };
    await launchWorkItemFromSpec({ gh: opts.gh, store, chat, spec: match.envelope.spec, actor: match.envelope.actor });
    await deleteInboxRef(opts.gh, match.ref);
    return;
  }

  const streamId = opts.chatId ?? `warm_${ulid().slice(0, 10).toLowerCase()}`;
  const live = new LivePublisher({
    gh: opts.gh, id: streamId, kind: "chat", chatId: opts.chatId ?? null,
    budgetUsd: config.limits.chat_thread_usd, debounceMs: 1_500, actionsRunId: opts.actionsRunId ?? null,
  });
  const apiKey = opts.anthropicApiKey ?? process.env["ANTHROPIC_API_KEY"] ?? "";

  try {
    if (opts.mode === "turn" && opts.messageText && opts.chatId) {
      await handleChatTurn({
        gh: opts.gh, store, repoDir: opts.repoDir, chatId: opts.chatId, actor: opts.actor,
        text: opts.messageText, issue: opts.issueNumber ?? null, anthropicApiKey: apiKey, live,
      });
      return;
    }

    const warmMs = config.limits.chat_warm_minutes * 60_000;
    let lastActivity = Date.now();
    await store.setWarmChat({
      live_ref: live.refName, heartbeat_at: new Date().toISOString(),
      actions_run_id: opts.actionsRunId ?? null, active_chat_id: opts.chatId ?? null,
    });

    while (Date.now() - lastActivity < warmMs) {
      const items = await pollInboxEnvelopes(opts.gh);
      const chatItems = items.filter((x) => x.envelope.kind === "chat_turn" || x.envelope.kind === "approve");
      for (const item of chatItems) {
        lastActivity = Date.now();
        const env: InboxEnvelope = item.envelope;
        await deleteInboxRef(opts.gh, item.ref);
        if (env.kind === "approve") {
          const chat = (await store.readChat(env.chat_id)) ?? {
            schema: "chat/1", id: env.chat_id, title: env.spec.title,
            created_at: new Date().toISOString(), updated_at: new Date().toISOString(), spent_usd: 0, turns: [],
          };
          await launchWorkItemFromSpec({ gh: opts.gh, store, chat, spec: env.spec, actor: env.actor });
        } else if (env.kind === "chat_turn") {
          await handleChatTurn({
            gh: opts.gh, store, repoDir: opts.repoDir, chatId: env.chat_id, actor: env.actor,
            text: env.text, ...(env.title ? { title: env.title } : {}), issue: env.issue ?? null, anthropicApiKey: apiKey, live,
          });
        }
      }
      await new Promise((r) => setTimeout(r, 1_500));
    }
  } finally {
    await store.setWarmChat(null).catch(() => undefined);
    await live.close();
  }
}
