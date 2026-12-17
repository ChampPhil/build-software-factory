import { appendFeedLine, type BillingMode, type InboxEnvelope, type LiveDoc, type LiveLine, type LiveStep, type Pipeline, type ToolSummaryPill } from "@bsf/shared";
import type { GitHub } from "../lib/github.js";
import { DataRefStore } from "../lib/dataref.js";

export const MAX_CHECK_SUMMARY_BYTES = 48 * 1024;
const MAX_LIVE_LINES = 80;
/** A quiet step (a long test run) still says it is alive this often. */
const HEARTBEAT_MS = 30_000;

export function capCheckSummary(markdown: string, maxBytes = MAX_CHECK_SUMMARY_BYTES): string {
  const buf = Buffer.from(markdown, "utf8");
  if (buf.length <= maxBytes) return markdown;
  const notice = "...[earlier output trimmed for GitHub Check Run; view full output on the Dashboard]\n\n";
  const tailBudget = Math.max(256, maxBytes - Buffer.byteLength(notice, "utf8"));
  return notice + buf.subarray(buf.length - tailBudget).toString("utf8");
}

export interface LivePublisherOptions {
  readonly gh: GitHub;
  readonly id: string;
  readonly kind: "chat" | "work";
  readonly workItem?: string | null;
  readonly chatId?: string | null;
  readonly budgetUsd: number;
  readonly debounceMs?: number;
  readonly checkRunId?: number | null;
  readonly actionsRunId?: number | null;
  readonly billingMode?: BillingMode;
  readonly pipeline?: Pipeline;
}

export class LivePublisher {
  private readonly liveRef: string;
  private readonly debounceMs: number;
  private stage = "Starting…";
  private attempt: number | undefined;
  private maxAttempts: number | undefined;
  private spentUsd = 0;
  private streamingMarkdown = "";
  private toolPills: ToolSummaryPill[] = [];
  private lines: LiveLine[] = [];
  private timer: NodeJS.Timeout | undefined;
  private flushing: Promise<void> = Promise.resolve();
  private closed = false;
  private step: LiveStep | undefined;
  private readonly startedAt = new Date().toISOString();
  private heartbeat: NodeJS.Timeout | undefined;
  private lastStepKey: string | undefined;

  constructor(private readonly opts: LivePublisherOptions) {
    this.liveRef = `refs/factory/live/${opts.id}`;
    this.debounceMs = opts.debounceMs ?? (opts.kind === "chat" ? 1_500 : 3_500);
    if (opts.kind === "work") {
      this.heartbeat = setInterval(() => { void this.flush(); }, HEARTBEAT_MS);
      this.heartbeat.unref();
    }
  }

  get refName(): string { return this.liveRef; }

  setStage(stage: string, attempt?: number, maxAttempts?: number, step?: LiveStep): void {
    this.stage = stage;
    if (step !== undefined) this.step = step;
    if (attempt !== undefined) this.attempt = attempt;
    if (maxAttempts !== undefined) this.maxAttempts = maxAttempts;
    this.pushLine({ at: new Date().toISOString(), kind: "stage", text: stage }, this.spentUsd);
  }

  /**
   * One line about one recipe item (a setup command, a service, a daemon, a check). A later line about the same item
   * replaces the earlier one while it is the newest, so a long step shows its progress without filling the list.
   */
  pushStep(key: string, text: string): void {
    const line: LiveLine = { at: new Date().toISOString(), kind: "stage", text };
    if (this.lastStepKey === key && this.lines.length > 0) {
      this.lines = [...this.lines.slice(0, -1), line];
      this.scheduleFlush();
      return;
    }
    this.pushLine(line, this.spentUsd);
    this.lastStepKey = key;
  }

  pushLine(line: LiveLine, spentUsd: number): void {
    this.lastStepKey = undefined;
    this.spentUsd = spentUsd;
    if (line.kind === "text") this.streamingMarkdown = line.text;
    // A chat shows what is being said as one growing reply; a run keeps every step, words included.
    if (line.kind !== "text" || this.opts.kind === "work") {
      // A sentence still being written replaces its earlier, shorter self instead of adding a line.
      this.lines = appendFeedLine(this.lines, line).slice(-MAX_LIVE_LINES);
      if (line.kind === "tool" && line.tool) {
        this.toolPills = [...this.toolPills.slice(-24), { tool: line.tool, label: line.text.slice(0, 120) }];
      }
    }
    this.scheduleFlush();
  }

  snapshot(): LiveDoc {
    return {
      schema: "live/2",
      id: this.opts.id,
      kind: this.opts.kind,
      ...(this.opts.workItem !== undefined ? { work_item: this.opts.workItem } : {}),
      ...(this.opts.chatId !== undefined ? { chat_id: this.opts.chatId } : {}),
      stage: this.stage,
      ...(this.step !== undefined ? { step: this.step } : {}),
      ...(this.opts.pipeline !== undefined ? { pipeline: this.opts.pipeline } : {}),
      started_at: this.startedAt,
      ...(this.attempt !== undefined ? { attempt: this.attempt } : {}),
      ...(this.maxAttempts !== undefined ? { max_attempts: this.maxAttempts } : {}),
      spent_usd: Math.round(this.spentUsd * 100) / 100,
      budget_usd: this.opts.budgetUsd,
      updated_at: new Date().toISOString(),
      ...(this.streamingMarkdown ? { streaming_markdown: this.streamingMarkdown } : {}),
      ...(this.toolPills.length > 0 ? { tool_pills: this.toolPills } : {}),
      lines: this.lines,
      ...(this.opts.actionsRunId !== undefined ? { actions_run_id: this.opts.actionsRunId } : {}),
      ...(this.opts.checkRunId !== undefined ? { check_run_id: this.opts.checkRunId } : {}),
    };
  }

  private scheduleFlush(): void {
    if (this.closed || this.timer) return;
    this.timer = setTimeout(() => { this.timer = undefined; void this.flush(); }, this.debounceMs);
    this.timer.unref();
  }

  async flush(): Promise<void> {
    if (this.closed) return;
    const doc = this.snapshot();
    this.flushing = this.flushing.then(async () => {
      try { await this.writeParentlessStatus(doc); } catch { /* non-fatal */ }
      if (this.opts.checkRunId) {
        try {
          const isSub = this.opts.billingMode === "subscription";
          const costTitle = isSub
            ? `Included (~$${doc.spent_usd.toFixed(2)} est.)`
            : `$${doc.spent_usd.toFixed(2)} / $${doc.budget_usd.toFixed(2)}`;
          const summary = capCheckSummary(renderCheckSummary(doc, this.opts.billingMode));
          await this.opts.gh.send("PATCH", `repos/${this.opts.gh.repo}/check-runs/${this.opts.checkRunId}`, {
            output: { title: `${doc.stage} (${costTitle})`, summary },
          });
        } catch { /* non-fatal */ }
      }
    });
    await this.flushing;
  }

  private async writeParentlessStatus(doc: LiveDoc): Promise<void> {
    const base = `repos/${this.opts.gh.repo}`;
    const blob = await this.opts.gh.send<{ sha: string }>("POST", `${base}/git/blobs`, { content: `${JSON.stringify(doc, null, 2)}\n`, encoding: "utf-8" });
    const tree = await this.opts.gh.send<{ sha: string }>("POST", `${base}/git/trees`, { tree: [{ path: "status.json", mode: "100644", type: "blob", sha: blob.sha }] });
    const commit = await this.opts.gh.send<{ sha: string }>("POST", `${base}/git/commits`, { message: `live: ${doc.stage}`, tree: tree.sha, parents: [] });
    const shortRef = this.liveRef.replace(/^refs\//, "");
    try {
      await this.opts.gh.send("PATCH", `${base}/git/refs/${shortRef}`, { sha: commit.sha, force: true });
    } catch {
      await this.opts.gh.send("POST", `${base}/git/refs`, { ref: this.liveRef, sha: commit.sha });
    }
  }

  async close(): Promise<void> {
    this.closed = true;
    if (this.heartbeat) clearInterval(this.heartbeat);
    if (this.timer) { clearTimeout(this.timer); this.timer = undefined; }
    await this.flushing;
    try {
      await this.opts.gh.send("DELETE", `repos/${this.opts.gh.repo}/git/refs/${this.liveRef.replace(/^refs\//, "")}`);
    } catch { /* already deleted */ }
  }
}

function renderCheckSummary(doc: LiveDoc, billingMode?: BillingMode): string {
  const attemptSuffix = doc.attempt && !doc.stage.includes("Attempt") ? ` (Attempt ${doc.attempt}/${doc.max_attempts ?? 3})` : "";
  const costText = billingMode === "subscription"
    ? `Included (~$${doc.spent_usd.toFixed(2)} est.)`
    : `$${doc.spent_usd.toFixed(2)} / $${doc.budget_usd.toFixed(2)}`;
  const parts: string[] = [
    `**Stage:** ${doc.stage}${attemptSuffix} · **Spent:** ${costText}`,
    "",
  ];
  if (doc.streaming_markdown) parts.push(doc.streaming_markdown, "");
  if (doc.lines.length > 0) parts.push("### Recent Activity", ...doc.lines.slice(-20).map((l) => `- \`${l.kind}\` ${l.text}`));
  return parts.join("\n");
}

export interface InboxRefItem {
  readonly ref: string;
  readonly envelope: InboxEnvelope;
}

export async function pollInboxEnvelopes(gh: GitHub): Promise<readonly InboxRefItem[]> {
  let refs: readonly { ref: string; object: { sha: string } }[] = [];
  try { refs = await gh.get<{ ref: string; object: { sha: string } }[]>(`repos/${gh.repo}/git/matching-refs/factory/inbox`); } catch { return []; }
  const out: InboxRefItem[] = [];
  for (const r of refs) {
    try {
      const store = new DataRefStore(gh, r.ref);
      const raw = await store.read("envelope.json");
      if (!raw) continue;
      out.push({ ref: r.ref, envelope: JSON.parse(raw) as InboxEnvelope });
    } catch { /* skip */ }
  }
  return out.sort((a, b) => a.envelope.at.localeCompare(b.envelope.at));
}

export async function deleteInboxRef(gh: GitHub, ref: string): Promise<void> {
  try { await gh.send("DELETE", `repos/${gh.repo}/git/refs/${ref.replace(/^refs\//, "")}`); } catch { /* ignore */ }
}

/**
 * Delete leftover live refs. With `workItem`, only that item's refs are removed, whatever their age.
 * Without it, only refs whose own status proves they are older than `maxAgeMs` are removed.
 * A ref whose status cannot be read is left alone: it may belong to a run that is still working.
 */
export async function reapStaleLiveRefs(
  gh: GitHub,
  opts: { readonly maxAgeMs?: number; readonly workItem?: string } = {},
): Promise<number> {
  const maxAgeMs = opts.maxAgeMs ?? 3 * 60 * 60 * 1000;
  let refs: readonly { ref: string; object: { sha: string } }[] = [];
  try { refs = await gh.get<{ ref: string; object: { sha: string } }[]>(`repos/${gh.repo}/git/matching-refs/factory/live`); } catch { return 0; }
  let reaped = 0;
  const now = Date.now();
  for (const r of refs) {
    try {
      const raw = await new DataRefStore(gh, r.ref).read("status.json");
      if (!raw) continue;
      const doc = JSON.parse(raw) as { updated_at?: string; work_item?: string };
      const ts = doc.updated_at ? Date.parse(doc.updated_at) : NaN;
      const remove = opts.workItem !== undefined
        ? doc.work_item === opts.workItem
        : Number.isFinite(ts) && now - ts >= maxAgeMs;
      if (remove) {
        await gh.send("DELETE", `repos/${gh.repo}/git/refs/${r.ref.replace(/^refs\//, "")}`);
        reaped++;
      }
    } catch { /* ignore */ }
  }
  return reaped;
}
