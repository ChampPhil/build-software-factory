import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import YAML from "yaml";
import type {
  ChatDoc,
  FactoryConfig,
  PolicyConfig,
  RunDoc,
  StateChatSummary,
  StateDoc,
  StateRunSummary,
  StateWarmChat,
  StateWorkflowUpdate,
  WorkItemDoc,
} from "@bsf/shared";
import { assertValid } from "../lib/schema.js";
import { DATA_REF, DataRefStore, MEDIA_REF, type Change } from "../lib/dataref.js";
import type { GitHub } from "../lib/github.js";

export interface BudgetLedger {
  readonly month: string;
  readonly spent_usd: number;
  readonly updated_at: string;
}

export function emptyState(now = new Date().toISOString()): StateDoc {
  return {
    schema: "state/1",
    updated_at: now,
    recent_chats: [],
    open_items: [],
    recent_runs: [],
    merge_queue: [],
    warm_chat: null,
    metrics: { runs_30d: 0, merged_30d: 0, merged_without_edits_30d: 0, total_cost_usd_30d: 0, avg_duration_sec_30d: 0 },
  };
}

export function loadFactoryConfig(repoDir: string): FactoryConfig {
  const file = join(repoDir, ".factory", "definition", "factory.yaml");
  if (!existsSync(file)) throw new Error(`Missing ${file}.`);
  return assertValid<FactoryConfig>("factory", YAML.parse(readFileSync(file, "utf8")));
}

export function loadPolicyConfig(repoDir: string): PolicyConfig {
  const file = join(repoDir, ".factory", "definition", "policy.yaml");
  if (!existsSync(file)) throw new Error(`Missing ${file}.`);
  return assertValid<PolicyConfig>("policy", YAML.parse(readFileSync(file, "utf8")));
}

export class FactoryStore {
  readonly data: DataRefStore;
  readonly media: DataRefStore;

  constructor(readonly gh: GitHub) {
    this.data = new DataRefStore(gh, DATA_REF);
    this.media = new DataRefStore(gh, MEDIA_REF);
  }

  async readState(): Promise<StateDoc> { return (await this.data.readJson<StateDoc>("state.json")) ?? emptyState(); }

  async readBudget(now = new Date()): Promise<BudgetLedger> {
    const month = now.toISOString().slice(0, 7);
    const cur = await this.data.readJson<BudgetLedger>("budget.json");
    return cur && cur.month === month ? cur : { month, spent_usd: 0, updated_at: now.toISOString() };
  }

  async recordSpend(deltaUsd: number, now = new Date()): Promise<BudgetLedger> {
    const month = now.toISOString().slice(0, 7);
    return await this.data.updateJson<BudgetLedger, BudgetLedger>(
      "budget.json",
      (cur) => {
        const base = cur && cur.month === month ? cur.spent_usd : 0;
        const next: BudgetLedger = { month, spent_usd: Math.round((base + Math.max(0, deltaUsd)) * 100) / 100, updated_at: now.toISOString() };
        return { next, result: next };
      },
      `budget: +$${deltaUsd.toFixed(2)}`,
    );
  }

  async readChat(chatId: string): Promise<ChatDoc | null> { return await this.data.readJson<ChatDoc>(`chats/${chatId}.json`); }
  async readWorkItem(id: string): Promise<WorkItemDoc | null> { return await this.data.readJson<WorkItemDoc>(`items/${id}.json`); }
  async readRun(id: string): Promise<RunDoc | null> { return await this.data.readJson<RunDoc>(`runs/${id}.json`); }

  async saveChat(chat: ChatDoc, warmChat?: StateWarmChat | null): Promise<void> {
    assertValid("chat", chat);
    await this.data.updateAll(async () => {
      const state = (await this.data.readJson<StateDoc>("state.json")) ?? emptyState();
      const lastTurn = chat.turns[chat.turns.length - 1];
      const existingChat = state.recent_chats.find((c) => c.id === chat.id);
      const activeWorkItem = lastTurn?.pipeline_result
        ? null
        : (lastTurn?.launched_work_item ?? existingChat?.active_work_item ?? null);
      const summary: StateChatSummary = {
        id: chat.id,
        title: chat.title,
        issue: chat.issue ?? null,
        updated_at: chat.updated_at,
        spent_usd: Math.round(chat.spent_usd * 100) / 100,
        active_work_item: activeWorkItem,
        ...(lastTurn?.text ? { last_preview: lastTurn.text.slice(0, 140) } : {}),
      };
      const nextState: StateDoc = {
        ...state,
        updated_at: new Date().toISOString(),
        recent_chats: [summary, ...state.recent_chats.filter((c) => c.id !== chat.id)].slice(0, 50),
        ...(warmChat !== undefined ? { warm_chat: warmChat } : {}),
      };
      assertValid("state", nextState);
      return {
        changes: [
          { path: `chats/${chat.id}.json`, content: `${JSON.stringify(chat, null, 2)}\n` },
          { path: "state.json", content: `${JSON.stringify(nextState, null, 2)}\n` },
        ],
        result: undefined,
      };
    }, `chat: update ${chat.id}`);
  }

  /** Records the upgrade that waits for a person's sign-in to write its workflow files, or clears it with null. */
  async setWorkflowUpdate(pending: StateWorkflowUpdate | null): Promise<void> {
    await this.data.updateJson<StateDoc, void>(
      "state.json",
      (cur) => {
        const { workflow_update: _drop, ...rest } = cur ?? emptyState();
        void _drop;
        const next: StateDoc = { ...rest, updated_at: new Date().toISOString(), ...(pending ? { workflow_update: pending } : {}) };
        assertValid("state", next);
        return { next, result: undefined };
      },
      pending ? "upgrade: workflow files wait for an update" : "upgrade: workflow files are up to date",
    );
  }

  async setWarmChat(warmChat: StateWarmChat | null): Promise<void> {
    await this.data.updateJson<StateDoc, void>(
      "state.json",
      (cur) => {
        const next: StateDoc = { ...(cur ?? emptyState()), updated_at: new Date().toISOString(), warm_chat: warmChat };
        assertValid("state", next);
        return { next, result: undefined };
      },
      warmChat ? "chat: warm heartbeat" : "chat: warm parked",
    );
  }

  async saveWorkAndRun(item: WorkItemDoc, run?: RunDoc): Promise<void> {
    assertValid("work-item", item);
    if (run) assertValid("run", run);
    await this.data.updateAll(async () => {
      const state = (await this.data.readJson<StateDoc>("state.json")) ?? emptyState();
      const isOpen = item.status !== "merged" && item.status !== "dropped";
      const open_items = [...(isOpen ? [item] : []), ...state.open_items.filter((x) => x.id !== item.id)].slice(0, 100);
      let recent_runs = state.recent_runs;
      if (run) {
        const summary: StateRunSummary = {
          id: run.id, work_item: run.work_item, pipeline: run.pipeline, title: item.title, pr: run.pr,
          outcome: run.outcome, cost_usd: Math.round(run.cost_usd * 100) / 100, duration_sec: run.duration_sec,
          started_at: run.started_at, ended_at: run.ended_at, gates: run.gates,
          ...(run.harness_driver ? { harness_driver: run.harness_driver } : {}),
          ...(run.billing_mode ? { billing_mode: run.billing_mode } : {}),
        };
        recent_runs = [summary, ...state.recent_runs.filter((r) => r.id !== run.id)].slice(0, 100);
      }
      const cutoff = Date.now() - 30 * 86_400_000;
      const windowRuns = recent_runs.filter((r) => Date.parse(r.started_at) >= cutoff);
      const totalCost = Math.round(windowRuns.reduce((s, r) => s + r.cost_usd, 0) * 100) / 100;
      const avgDur = windowRuns.length > 0 ? Math.round(windowRuns.reduce((s, r) => s + r.duration_sec, 0) / windowRuns.length) : 0;
      const merged30d = windowRuns.filter((r) => r.outcome === "passed").length;
      const nextState: StateDoc = {
        ...state,
        updated_at: new Date().toISOString(),
        open_items,
        recent_runs,
        metrics: { runs_30d: windowRuns.length, merged_30d: merged30d, merged_without_edits_30d: merged30d, total_cost_usd_30d: totalCost, avg_duration_sec_30d: avgDur },
      };
      assertValid("state", nextState);
      const changes: Change[] = [
        { path: `items/${item.id}.json`, content: `${JSON.stringify(item, null, 2)}\n` },
        { path: "state.json", content: `${JSON.stringify(nextState, null, 2)}\n` },
      ];
      if (run) changes.push({ path: `runs/${run.id}.json`, content: `${JSON.stringify(run, null, 2)}\n` });
      return { changes, result: undefined };
    }, run ? `run: ${run.id} (${run.outcome})` : `item: ${item.id} (${item.status})`);
  }

  async uploadMediaFiles(files: readonly { readonly path: string; readonly bytes: Buffer }[], message: string): Promise<string | null> {
    if (files.length === 0) return null;
    return this.media.commitWithRetry(
      async () => files.map((f) => ({ path: f.path, content: f.bytes.toString("base64"), encoding: "base64" as const })),
      message,
    );
  }
}
