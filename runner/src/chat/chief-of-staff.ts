import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { basename, extname, join, posix } from "node:path";
import { tmpdir } from "node:os";
import { minimatch } from "minimatch";
import YAML from "yaml";
import {
  describeOperation,
  formatSpecBlock,
  isStoppedStatus,
  parseChatOperations,
  parseSlashCommand,
  type BillingMode,
  type ChatOperation,
  type StateDoc,
  type ChatAttachment,
  type ChatAttachmentKind,
  type ChatDoc,
  type ChatTurn,
  type DefinitionEditFile,
  type GuardrailList,
  type InboxEnvelope,
  type Pipeline,
  type ProposedDefinitionEdit,
  type ProposedSpec,
  type WorkItemDoc,
} from "@bsf/shared";
import { redactValues } from "../lib/redact.js";
import { ulid } from "../lib/ids.js";
import type { GitHub } from "../lib/github.js";
import { assertValid } from "../lib/schema.js";
import { classifyHarnessError, resolveHarness, runHarnessSession } from "../harness/index.js";
import { renderGuardrailsMarkdown, scanDiffForSecrets } from "../guardrails/engine.js";
import { deleteInboxRef, LivePublisher, pollInboxEnvelopes, type InboxRefItem } from "../live/live-publisher.js";
import { FactoryStore, loadFactoryConfig } from "../state/store.js";
import { dispatchOrQueue } from "../work/dispatch.js";
import { dropWorkItems } from "../work/drop.js";
import { renderDefinitionEditPrBody } from "../work/pr-body.js";

export interface ChatRunOptions {
  readonly gh: GitHub;
  readonly repoDir: string;
  readonly mode: "warm" | "turn" | "approve" | "apply-edit" | "drop";
  readonly chatId?: string;
  readonly inboxId?: string;
  readonly issueNumber?: number;
  readonly actor: string;
  readonly messageText?: string;
  /** The pipeline the request's own label asks for. It wins over the chief's guess. */
  readonly requestedPipeline?: Pipeline;
  readonly anthropicApiKey?: string;
  readonly actionsRunId?: number | null;
  readonly warmMsOverride?: number;
  readonly heartbeatMsOverride?: number;
  readonly pollMsOverride?: number;
}

const MAX_ARTIFACT_FILE_BYTES = 25 * 1024 * 1024;
const MAX_ARTIFACT_TOTAL_BYTES = 50 * 1024 * 1024;

function loadChiefPrompt(repoDir: string): string {
  for (const p of [join(repoDir, ".factory", "prompts", "chief-of-staff.md"), join(repoDir, "templates", "prompts", "chief-of-staff.md")]) {
    if (existsSync(p)) return readFileSync(p, "utf8").trim();
  }
  return "You are the Software Factory Chief of Staff. Answer questions plainly, propose specs for work, or delegate directly when asked.";
}

export function classifyAttachment(filename: string): { readonly kind: ChatAttachmentKind; readonly mime: string; readonly isText: boolean } {
  const ext = extname(filename).toLowerCase();
  const map: Record<string, { kind: ChatAttachmentKind; mime: string; isText: boolean }> = {
    ".png": { kind: "image", mime: "image/png", isText: false },
    ".jpg": { kind: "image", mime: "image/jpeg", isText: false },
    ".jpeg": { kind: "image", mime: "image/jpeg", isText: false },
    ".webp": { kind: "image", mime: "image/webp", isText: false },
    ".gif": { kind: "image", mime: "image/gif", isText: false },
    ".svg": { kind: "image", mime: "image/svg+xml", isText: true },
    ".mp4": { kind: "video", mime: "video/mp4", isText: false },
    ".webm": { kind: "video", mime: "video/webm", isText: false },
    ".mov": { kind: "video", mime: "video/quicktime", isText: false },
    ".mp3": { kind: "audio", mime: "audio/mpeg", isText: false },
    ".wav": { kind: "audio", mime: "audio/wav", isText: false },
    ".ogg": { kind: "audio", mime: "audio/ogg", isText: false },
    ".m4a": { kind: "audio", mime: "audio/mp4", isText: false },
    ".pdf": { kind: "document", mime: "application/pdf", isText: false },
    ".docx": { kind: "document", mime: "application/vnd.openxmlformats-officedocument.wordprocessingml.document", isText: false },
    ".pptx": { kind: "document", mime: "application/vnd.openxmlformats-officedocument.presentationml.presentation", isText: false },
    ".xlsx": { kind: "document", mime: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", isText: false },
    ".md": { kind: "document", mime: "text/markdown", isText: true },
    ".txt": { kind: "document", mime: "text/plain", isText: true },
    ".html": { kind: "document", mime: "text/html", isText: true },
    ".csv": { kind: "data", mime: "text/csv", isText: true },
    ".tsv": { kind: "data", mime: "text/tab-separated-values", isText: true },
    ".json": { kind: "data", mime: "application/json", isText: true },
    ".yaml": { kind: "data", mime: "text/yaml", isText: true },
    ".yml": { kind: "data", mime: "text/yaml", isText: true },
    ".js": { kind: "code", mime: "text/javascript", isText: true },
    ".ts": { kind: "code", mime: "text/typescript", isText: true },
    ".jsx": { kind: "code", mime: "text/jsx", isText: true },
    ".tsx": { kind: "code", mime: "text/tsx", isText: true },
    ".py": { kind: "code", mime: "text/x-python", isText: true },
    ".sh": { kind: "code", mime: "text/x-shellscript", isText: true },
    ".sql": { kind: "code", mime: "application/sql", isText: true },
    ".css": { kind: "code", mime: "text/css", isText: true },
  };
  return map[ext] ?? { kind: "file", mime: "application/octet-stream", isText: false };
}

function sanitizeFilename(name: string): string {
  const base = basename(name).replace(/[^a-zA-Z0-9._-]+/g, "_").replace(/^_+/, "");
  return base || "artifact.bin";
}

function collectFilesRecursive(dir: string, prefix = ""): { rel: string; full: string; size: number }[] {
  if (!existsSync(dir)) return [];
  const out: { rel: string; full: string; size: number }[] = [];
  for (const name of readdirSync(dir).sort()) {
    if (name.startsWith(".")) continue;
    const full = join(dir, name);
    const st = statSync(full);
    const rel = prefix ? `${prefix}/${name}` : name;
    if (st.isDirectory()) out.push(...collectFilesRecursive(full, rel));
    else if (st.isFile()) out.push({ rel, full, size: st.size });
  }
  return out;
}

export function collectChatArtifacts(opts: {
  readonly outDir: string;
  readonly chatId: string;
  readonly turnId: string;
  readonly secrets: readonly string[];
}): {
  readonly records: ChatAttachment[];
  readonly uploads: { path: string; bytes: Buffer }[];
  readonly warnings: string[];
} {
  const artifactsDir = join(opts.outDir, "artifacts");
  const files = collectFilesRecursive(artifactsDir);
  const records: ChatAttachment[] = [];
  const uploads: { path: string; bytes: Buffer }[] = [];
  const warnings: string[] = [];
  let totalBytes = 0;

  for (const f of files) {
    if (f.size > MAX_ARTIFACT_FILE_BYTES) {
      warnings.push(`Skipped artifact ${f.rel} (exceeds 25 MB limit).`);
      continue;
    }
    if (totalBytes + f.size > MAX_ARTIFACT_TOTAL_BYTES) {
      warnings.push(`Skipped artifact ${f.rel} (turn total exceeds 50 MB limit).`);
      continue;
    }
    const bytes = readFileSync(f.full);
    const meta = classifyAttachment(f.rel);
    if (meta.isText) {
      const hits = scanDiffForSecrets(bytes.toString("utf8"), opts.secrets);
      if (hits.length > 0) {
        warnings.push(`Blocked artifact ${f.rel} because it contained a secret (${hits[0]}).`);
        continue;
      }
    }
    totalBytes += f.size;
    const safeRel = f.rel.split("/").map(sanitizeFilename).join("/");
    const mediaPath = `chats/${opts.chatId}/artifacts/${opts.turnId}/${safeRel}`;
    records.push({ name: basename(f.rel), mime: meta.mime, size: f.size, path: mediaPath, kind: meta.kind });
    uploads.push({ path: mediaPath, bytes });
  }
  return { records, uploads, warnings };
}

/**
 * What a chat edit may change. One rule: the owner approves the edit in the chat, and that approval is the review.
 * So the settings file, the sandbox files, the prompts and the guardrails are all open to a chat edit.
 * This is separate from `policy.paths.protected`, which only stops the factory's agents from editing those files
 * on their own (the policy check on agent pipelines). Workflows and application code are never chat edits.
 */
export const CHAT_EDITABLE_PATHS: readonly string[] = [
  ".factory/definition/factory.yaml",
  ".factory/prompts/**",
  ".factory/sandbox/**",
  ".factory/guardrails/**",
];

export function validateDefinitionEdits(opts: {
  readonly repoDir: string;
  readonly edits: readonly DefinitionEditFile[];
  readonly secrets: readonly string[];
}): { readonly ok: boolean; readonly errors: readonly string[]; readonly resolvedEdits: readonly DefinitionEditFile[] } {
  const errors: string[] = [];
  const resolved: DefinitionEditFile[] = [];
  let syncedGuardrailsMd: string | null = null;

  if (opts.edits.length === 0) {
    return { ok: false, errors: ["At least one file edit is required."], resolvedEdits: [] };
  }

  for (const raw of opts.edits) {
    const norm = posix.normalize(raw.path.replace(/\\/g, "/").replace(/^\.\//, ""));
    if (!norm || norm.startsWith("/") || norm.startsWith("..") || norm.includes("/../")) {
      errors.push(`Invalid file path: ${raw.path}`);
      continue;
    }
    if (norm.startsWith(".github/workflows/")) {
      errors.push(`${norm} is a GitHub Actions workflow and must go through the full definition pipeline.`);
      continue;
    }
    if (!CHAT_EDITABLE_PATHS.some((p) => minimatch(norm, p, { dot: true }))) {
      errors.push(`${norm} is not something a chat edit can change. A chat edit can change the settings file, the sandbox files, the prompts and the guardrails. For anything else, ask for a full change.`);
      continue;
    }

    const secretHits = scanDiffForSecrets(raw.content, opts.secrets);
    if (secretHits.length > 0) {
      errors.push(`${norm}: ${secretHits.join(" ")}`);
      continue;
    }

    try {
      if (norm === ".factory/definition/factory.yaml") {
        assertValid("factory", YAML.parse(raw.content));
      } else if (norm === ".factory/sandbox/sandbox.json") {
        assertValid("sandbox", JSON.parse(raw.content));
      } else if (norm === ".factory/guardrails/guardrails.yaml") {
        const parsed = assertValid<GuardrailList>("guardrails", YAML.parse(raw.content));
        syncedGuardrailsMd = renderGuardrailsMarkdown(parsed);
      }
    } catch (err) {
      errors.push(`Schema validation failed for ${norm}: ${err instanceof Error ? err.message : String(err)}`);
      continue;
    }

    const abs = join(opts.repoDir, norm);
    const prev = existsSync(abs) ? readFileSync(abs, "utf8") : undefined;
    resolved.push({
      path: norm,
      content: raw.content,
      ...(prev !== undefined ? { previous_content: prev } : {}),
    });
  }

  if (syncedGuardrailsMd !== null && !resolved.some((e) => e.path === ".factory/guardrails/GUARDRAILS.md")) {
    const mdAbs = join(opts.repoDir, ".factory", "guardrails", "GUARDRAILS.md");
    const prevMd = existsSync(mdAbs) ? readFileSync(mdAbs, "utf8") : undefined;
    resolved.push({
      path: ".factory/guardrails/GUARDRAILS.md",
      content: syncedGuardrailsMd,
      ...(prevMd !== undefined ? { previous_content: prevMd } : {}),
    });
  }

  return { ok: errors.length === 0, errors, resolvedEdits: resolved };
}

export async function applyDefinitionEdit(opts: {
  readonly gh: GitHub;
  readonly repoDir: string;
  readonly store: FactoryStore;
  readonly chat: ChatDoc;
  readonly edit: ProposedDefinitionEdit;
  readonly actor: string;
  readonly secrets: readonly string[];
}): Promise<{ readonly pr: number; readonly sha: string; readonly merged: boolean }> {
  const config = loadFactoryConfig(opts.repoDir);
  const check = validateDefinitionEdits({ repoDir: opts.repoDir, edits: opts.edit.edits, secrets: opts.secrets });
  if (!check.ok) {
    throw new Error(`Definition edit rejected: ${check.errors.join("; ")}`);
  }

  const repoInfo = await opts.gh.get<{ default_branch: string }>(`repos/${opts.gh.repo}`);
  const baseBranch = repoInfo.default_branch;
  const baseRef = await opts.gh.get<{ object: { sha: string } }>(`repos/${opts.gh.repo}/git/ref/heads/${encodeURIComponent(baseBranch)}`);
  const baseSha = baseRef.object.sha;
  const baseCommit = await opts.gh.get<{ tree: { sha: string } }>(`repos/${opts.gh.repo}/git/commits/${baseSha}`);

  const treeEntries: { path: string; mode: string; type: string; sha: string }[] = [];
  for (const file of check.resolvedEdits) {
    const blob = await opts.gh.send<{ sha: string }>("POST", `repos/${opts.gh.repo}/git/blobs`, {
      content: file.content,
      encoding: "utf-8",
    });
    treeEntries.push({ path: file.path, mode: "100644", type: "blob", sha: blob.sha });
  }

  const tree = await opts.gh.send<{ sha: string }>("POST", `repos/${opts.gh.repo}/git/trees`, {
    base_tree: baseCommit.tree.sha,
    tree: treeEntries,
  });

  const commit = await opts.gh.send<{ sha: string }>("POST", `repos/${opts.gh.repo}/git/commits`, {
    message: `factory(definition): ${opts.edit.summary}`,
    tree: tree.sha,
    parents: [baseSha],
  });

  const branchName = `factory/definition/chat-${opts.edit.id.replace(/[^a-zA-Z0-9_-]/g, "").slice(-10).toLowerCase()}`;
  await opts.gh.send("POST", `repos/${opts.gh.repo}/git/refs`, {
    ref: `refs/heads/${branchName}`,
    sha: commit.sha,
  });

  // Written before the merge is tried, so it never claims one that has not happened.
  const bodyInput = {
    repo: opts.gh.repo,
    actor: opts.actor,
    summary: opts.edit.summary,
    edits: check.resolvedEdits,
    chatId: opts.chat.id,
  };
  const prBody = renderDefinitionEditPrBody({ ...bodyInput, autoMerged: false });

  const pr = await opts.gh.send<{ number: number }>("POST", `repos/${opts.gh.repo}/pulls`, {
    title: `factory(definition): ${opts.edit.summary}`,
    head: branchName,
    base: baseBranch,
    body: prBody,
  });

  let merged = false;
  if (config.pipelines.definition.auto_merge) {
    try {
      await opts.gh.send("PUT", `repos/${opts.gh.repo}/pulls/${pr.number}/merge`, {
        merge_method: "squash",
      });
      merged = true;
    } catch {
      /* Branch protection may require CI checks first; PR stays open cleanly */
    }
    if (merged) {
      // Only now is "Applied automatically" true.
      await opts.gh.send("PATCH", `repos/${opts.gh.repo}/pulls/${pr.number}`, {
        body: renderDefinitionEditPrBody({ ...bodyInput, autoMerged: true }),
      }).catch(() => undefined);
    }
  }

  const now = new Date().toISOString();
  const appliedEdit: ProposedDefinitionEdit = {
    ...opts.edit,
    edits: check.resolvedEdits,
    applied_pr: pr.number,
    applied_sha: commit.sha,
    auto_applied: merged,
  };
  const confirmTurn: ChatTurn = {
    id: `t_${ulid()}`,
    role: "assistant",
    actor: "chief-of-staff",
    at: now,
    text: merged
      ? `Applied and merged **${opts.edit.summary}** in PR #${pr.number} (\`${commit.sha.slice(0, 7)}\`).`
      : `Opened PR #${pr.number} for **${opts.edit.summary}** (\`${commit.sha.slice(0, 7)}\`). It passed schema and policy validation and is ready to merge.`,
    proposed_definition_edit: appliedEdit,
  };
  await opts.store.saveChat({
    ...opts.chat,
    updated_at: now,
    turns: [...opts.chat.turns, confirmTurn],
  });

  return { pr: pr.number, sha: commit.sha, merged };
}

/** The item is already recorded as failed, so trying the same message again would hide the failure. */
class LaunchError extends Error {}

export async function launchWorkItemFromSpec(opts: {
  readonly gh: GitHub;
  readonly repoDir: string;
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
  let started: "started" | "queued";
  try {
    const repoInfo = await opts.gh.get<{ default_branch: string }>(`repos/${opts.gh.repo}`);
    started = await dispatchOrQueue({
      gh: opts.gh, store: opts.store, config: loadFactoryConfig(opts.repoDir), item, ref: repoInfo.default_branch,
      mode: item.candidates === 2 ? "tournament" : "standard",
    });
  } catch (err) {
    // An item nothing will ever run must not sit at "queued".
    const reason = `The run could not be started: ${(err instanceof Error ? err.message : String(err)).slice(0, 300)}`;
    await opts.store.saveWorkAndRun({ ...item, status: "escalated", blocked_reason: reason });
    throw new LaunchError(reason);
  }
  const launchTurn: ChatTurn = {
    id: `t_${ulid()}`, role: "assistant", actor: "chief-of-staff", at: now,
    text: started === "queued"
      ? `Queued **${item.title}** on the **${item.pipeline.replace("_", " ")}** pipeline. Too many runs are going at once, so it starts by itself as soon as one finishes.`
      : `Started **${item.title}** on the **${item.pipeline.replace("_", " ")}** pipeline${item.candidates === 2 ? " (Best-of-2 Tournament)" : ""}.`,
    launched_work_item: item.id,
  };
  await opts.store.saveChat({ ...opts.chat, issue: issueNum, updated_at: now, turns: [...opts.chat.turns, launchTurn] });
  return item;
}

interface ParsedChiefAction {
  readonly reply: string;
  readonly proposed_spec?: ProposedSpec;
  readonly launch?: { readonly pipeline: Pipeline; readonly title: string; readonly spec_markdown: string; readonly candidates?: 1 | 2 };
  /** What the chief asks to be done for the person. The person's own browser carries these out. */
  readonly operations?: readonly ChatOperation[];
  readonly definition_edit?: { readonly summary: string; readonly edits: readonly DefinitionEditFile[]; readonly auto_apply?: boolean };
}

/** When the request itself says which pipeline it is for (a label), that decides it. The chief cannot move it. */
export function withRequestedPipeline(parsed: ParsedChiefAction, pipeline: Pipeline | undefined): ParsedChiefAction {
  if (!pipeline) return parsed;
  return {
    ...parsed,
    ...(parsed.proposed_spec ? { proposed_spec: { ...parsed.proposed_spec, pipeline } } : {}),
    ...(parsed.launch ? { launch: { ...parsed.launch, pipeline } } : {}),
  };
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
      const startPipelines: Record<string, Pipeline> = {
        start_product_work: "product_work", start_gardening: "gardening", start_hardening: "hardening",
        start_conflict_fix: "conflict", start_definition_change: "definition",
      };
      if (typeof action === "string" && Object.hasOwn(startPipelines, action)) {
        // The title and the brief are helpful but not worth refusing to start over: a short request such as "fix one
        // typo" is a whole request. Without them, the reply's first sentence names the work.
        const title = typeof obj["title"] === "string" && obj["title"].trim() !== "" ? obj["title"].trim() : titleFromReply(reply);
        return {
          reply,
          launch: {
            pipeline: startPipelines[action]!,
            title,
            spec_markdown: typeof obj["spec_markdown"] === "string" && obj["spec_markdown"].trim() !== "" ? obj["spec_markdown"] : reply || title,
            candidates: obj["candidates"] === 2 ? 2 : 1,
          },
        };
      }
      if (action === "operate" && Array.isArray(obj["operations"])) {
        const { operations, rejected } = parseChatOperations(obj["operations"]);
        const unprepared = rejected.length > 0 ? `\n\n> I could not prepare: ${rejected.join("; ")}.` : "";
        return { reply: `${reply}${unprepared}`.trim(), ...(operations.length > 0 ? { operations } : {}) };
      }
      if (action === "steer_active_run" && typeof obj["run_id"] === "string" && typeof obj["note"] === "string") {
        const { operations } = parseChatOperations([{ op: "steer", run_id: obj["run_id"], note: obj["note"] }]);
        return { reply, ...(operations.length > 0 ? { operations } : {}) };
      }
      if (action === "edit_factory_definition" && typeof obj["summary"] === "string" && Array.isArray(obj["edits"])) {
        const edits: DefinitionEditFile[] = [];
        for (const item of obj["edits"] as unknown[]) {
          if (item && typeof item === "object" && typeof (item as Record<string, unknown>)["path"] === "string" && typeof (item as Record<string, unknown>)["content"] === "string") {
            edits.push({
              path: (item as Record<string, string>)["path"]!,
              content: (item as Record<string, string>)["content"]!,
            });
          }
        }
        if (edits.length > 0) {
          return {
            reply,
            definition_edit: {
              summary: obj["summary"],
              edits,
              ...(typeof obj["auto_apply"] === "boolean" ? { auto_apply: obj["auto_apply"] } : {}),
            },
          };
        }
      }
      // A block that names an action this code cannot use is never shown to the person as raw JSON.
      if (typeof action === "string") {
        const said = rawText.replace(fenced[0], "").trim();
        return { reply: `${said || reply}\n\n> I could not prepare that action (\`${action.slice(0, 40)}\`). Please say it again, or use the Requests and Runs pages.`.trim() };
      }
    } catch { /* plain markdown */ }
  }
  return { reply: rawText.trim() || "I checked the repository and factory state." };
}

/** A short title for work the chief started without naming it: the reply's first sentence, plain, at most 80 characters. */
function titleFromReply(reply: string): string {
  const first = (reply.split(/(?<=[.!?])\s|\n/)[0] ?? "").replace(/[*_`#>]/g, "").trim().replace(/\.$/, "");
  const short = first.length > 80 ? `${first.slice(0, 77).replace(/\s+\S*$/, "")}...` : first;
  return short === "" ? "Work requested in chat" : short;
}

/**
 * What the chief can act on, in a few short lines each: the open requests and the latest runs, with the ids an action
 * needs. Kept small on purpose (a request's full text is not needed to stop it), so the chief can name the right one
 * when a person says "stop the waitlist one" and ask which one when two fit.
 */
export function actionTargets(state: Pick<StateDoc, "open_items" | "recent_runs">): {
  readonly requests: readonly Record<string, unknown>[];
  readonly runs: readonly Record<string, unknown>[];
} {
  return {
    requests: state.open_items.slice(0, 25).map((i) => ({
      id: i.id, title: i.title, pipeline: i.pipeline, status: i.status,
      ...(i.pr !== null ? { pr: i.pr } : {}), ...(i.issue !== null ? { issue: i.issue } : {}),
      ...(i.waiting ? { waiting: i.waiting.slice(0, 160) } : {}), ...(i.blocked_reason ? { blocked: i.blocked_reason.slice(0, 160) } : {}),
    })),
    runs: state.recent_runs.slice(0, 15).map((r) => ({ id: r.id, request: r.work_item, title: r.title, outcome: r.outcome, ...(r.pr !== null ? { pr: r.pr } : {}) })),
  };
}

/** Secrets are removed from everything an action carries before it is saved, because it ends up on GitHub. */
export function redactOperation(op: ChatOperation, secrets: readonly string[]): ChatOperation {
  const r = (v: string): string => redactValues(v, secrets);
  switch (op.op) {
    case "comment": case "request_changes": return { ...op, body: r(op.body) };
    case "steer": return { ...op, note: r(op.note) };
    case "approve_pr": return op.body === undefined ? op : { ...op, body: r(op.body) };
    case "drop_request": return { ...op, why: r(op.why) };
    default: return op;
  }
}

/**
 * What the Chief of Staff is told about money, so it never calls a subscription run a cost.
 *
 * billingMode: how the coding tool is paid for ("api" is real money; anything else is covered by a plan).
 */
export function billingNote(billingMode: BillingMode): string {
  return billingMode === "api"
    ? "Money: this factory pays per use (an API key). Dollar figures in the state are real spend."
    : "Money: this factory runs on a plan the owner already pays for. Nothing was charged for these runs. The dollar figures in the state are only a guess at what pay-per-use pricing would have been. Say \"included in your plan\", never \"cost\" or \"spent\", and leave the figures out unless asked.";
}

function formatTurnForHistory(t: ChatTurn, billingMode: BillingMode): string {
  const parts: string[] = [
    `${t.role === "user" ? `User (${t.actor})` : t.actor === "factory-pipeline" ? "Factory Pipeline Result" : "Chief of Staff"}:\n${t.text}`,
  ];
  if (t.attachments && t.attachments.length > 0) {
    parts.push(`Attached files: ${t.attachments.map((a) => `${a.name} (${a.mime}, ${a.size} bytes)`).join(", ")}`);
  }
  if (t.artifacts && t.artifacts.length > 0) {
    parts.push(`Generated artifacts: ${t.artifacts.map((a) => `${a.name} (${a.mime})`).join(", ")}`);
  }
  if (t.launched_work_item) {
    parts.push(`[Launched work item: ${t.launched_work_item}]`);
  }
  if (t.pipeline_result) {
    const r = t.pipeline_result;
    const cost = billingMode === "api" ? `$${r.cost_usd.toFixed(2)}` : `Included (~$${r.cost_usd.toFixed(2)} est.)`;
    parts.push(`[Pipeline ${r.pipeline} (${r.work_item_id}) ${r.outcome}${r.pr ? `, PR #${r.pr}` : ""}, ${cost}: ${r.summary.slice(0, 400)}]`);
  }
  if (t.operations && t.operations.length > 0) {
    parts.push(`[Actions you asked for: ${t.operations.map((o) => describeOperation(o)).join("; ")}]`);
  }
  if (t.proposed_definition_edit) {
    const d = t.proposed_definition_edit;
    const status = d.applied_pr ? `applied in PR #${d.applied_pr}` : "awaiting approval";
    parts.push(`[Definition edit (${status}): ${d.summary} (${d.edits.map((e) => e.path).join(", ")})]`);
  }
  return parts.join("\n");
}

async function handleChatTurn(opts: {
  readonly gh: GitHub; readonly store: FactoryStore; readonly repoDir: string;
  readonly chatId: string; readonly actor: string; readonly text: string;
  readonly title?: string; readonly issue?: number | null;
  readonly requestedPipeline?: Pipeline;
  readonly attachments?: readonly ChatAttachment[];
  readonly anthropicApiKey: string; readonly live: LivePublisher;
  readonly onUserSaved?: () => Promise<void>;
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
      await launchWorkItemFromSpec({ gh: opts.gh, repoDir: opts.repoDir, store: opts.store, chat, spec: slash.candidates ? { ...lastSpec, candidates: slash.candidates } : lastSpec, actor: opts.actor });
      return (await opts.store.readChat(chat.id)) ?? chat;
    }
  }

  const userTurn: ChatTurn = {
    id: `t_${ulid()}`, role: "user", actor: opts.actor, at: now, text: opts.text,
    ...(opts.attachments && opts.attachments.length > 0 ? { attachments: opts.attachments } : {}),
  };
  const withUser: ChatDoc = { ...chat, updated_at: now, turns: [...chat.turns, userTurn] };
  await opts.store.saveChat(withUser);
  if (opts.onUserSaved) await opts.onUserSaved();

  const remainingUsd = Math.max(0.05, config.limits.chat_thread_usd - chat.spent_usd);
  const scratchDir = join(tmpdir(), `bsf-chat-${chat.id}-${Date.now().toString(36)}`);
  const homeDir = join(scratchDir, "home");
  const inDir = join(scratchDir, "in");
  const outDir = join(scratchDir, "out");
  const artifactsDir = join(outDir, "artifacts");
  mkdirSync(homeDir, { recursive: true });
  mkdirSync(inDir, { recursive: true });
  mkdirSync(artifactsDir, { recursive: true });

  // Materialize recent user attachments from refs/factory/media into $BSF_IN_DIR
  const recentAttachments = withUser.turns
    .flatMap((t) => (t.attachments ?? []).map((a) => ({ turnId: t.id, att: a })))
    .slice(-10);
  const materializedFiles: string[] = [];
  for (const { att } of recentAttachments) {
    try {
      const rawB64 = await opts.store.media.read(att.path);
      if (!rawB64) continue;
      const localPath = join(inDir, sanitizeFilename(att.name));
      writeFileSync(localPath, Buffer.from(rawB64, "base64"));
      materializedFiles.push(`- \`${localPath}\` (${att.mime}, ${att.size} bytes)`);
    } catch { /* non-fatal */ }
  }

  opts.live.setStage("Chief of Staff thinking…");
  await opts.live.flush();

  const harness = resolveHarness(config, process.env, opts.anthropicApiKey);
  const secrets = [harness.authSecret].filter(Boolean);

  try {
    const MAX_HISTORY_TURNS = 24;
    const MAX_HISTORY_BYTES = 64_000;
    const recentTurns = withUser.turns.slice(-MAX_HISTORY_TURNS);
    let trimmedCount = withUser.turns.length - recentTurns.length;
    const formattedReversed: string[] = [];
    let histBytes = 0;
    for (let i = recentTurns.length - 1; i >= 0; i--) {
      const entry = formatTurnForHistory(recentTurns[i]!, harness.billingMode);
      const entryBytes = Buffer.byteLength(entry, "utf8");
      if (histBytes + entryBytes > MAX_HISTORY_BYTES && formattedReversed.length > 0) {
        trimmedCount += i + 1;
        break;
      }
      formattedReversed.push(entry);
      histBytes += entryBytes;
    }
    const historyParts = formattedReversed.reverse();
    if (trimmedCount > 0) {
      historyParts.unshift(`_(${trimmedCount} earlier turn(s) omitted to stay within prompt budget.)_`);
    }
    const history = historyParts.join("\n\n---\n\n");
    const state = await opts.store.readState();
    const prompt = [
      "## How money works here", billingNote(harness.billingMode), "",
      "## Current Factory State Summary",
      "```json", JSON.stringify({ metrics: state.metrics, ...(() => { const t = actionTargets(state); return { open_requests: t.requests, recent_runs: t.runs }; })() }, null, 2), "```",
      ...(materializedFiles.length > 0 ? ["", "## Attached Files Available in $BSF_IN_DIR", ...materializedFiles] : []),
      "", `## Artifacts Output Directory`, `Write any files you want to deliver to the user (documents, images, videos, charts, data) into \`${artifactsDir}\` (\`$BSF_OUT_DIR/artifacts\`).`,
      "", "## Conversation", history,
    ].join("\n");

    const run = await runHarnessSession(harness, {
      role: "chief_of_staff", model: config.models.chief_of_staff, prompt, systemPrompt: loadChiefPrompt(opts.repoDir),
      workspaceDir: opts.repoDir, homeDir, outDir, budgetUsd: remainingUsd,
      readOnly: true, timeoutMs: 180_000, forbiddenSecrets: secrets,
      extraEnv: { BSF_IN_DIR: inDir },
      onLiveEvent: (ev, s) => opts.live.pushLine(ev, chat.spent_usd + s),
    });

    const classifiedError = run.exitCode !== 0 || !run.finalText.trim()
      ? classifyHarnessError(harness.driver, `${run.finalText}\n${run.stderr}`)
      : null;
    const parsed = classifiedError
      ? { reply: classifiedError }
      : !run.finalText.trim()
        ? {
            reply: `The coding tool (${harness.driver}) ${run.exitCode === 0 ? "finished without answering" : `exited with code ${run.exitCode}`}${run.stderr.trim() ? `: ${redactValues(run.stderr, secrets).trim().slice(-400)}` : ""}. Check the workflow logs or run \`./.factory/bin/bsf harness test\`.`,
          }
        : withRequestedPipeline(parseChiefReply(run.finalText), opts.requestedPipeline);
    const turnSpent = run.spentUsd;
    await opts.store.recordSpend(turnSpent);

    const turnId = `t_${ulid()}`;
    const collected = collectChatArtifacts({
      outDir, chatId: chat.id, turnId, secrets,
    });
    if (collected.uploads.length > 0) {
      await opts.store.uploadMediaFiles(collected.uploads, `chat-artifacts: ${chat.id}/${turnId}`);
    }

    let replyText = parsed.reply;
    if (collected.warnings.length > 0) {
      replyText = `${replyText}\n\n> ${collected.warnings.join(" ")}`.trim();
    }

    let proposedDefEdit: ProposedDefinitionEdit | undefined;
    let shouldAutoApplyDefEdit = false;
    if (parsed.definition_edit) {
      const check = validateDefinitionEdits({
        repoDir: opts.repoDir,
        edits: parsed.definition_edit.edits,
        secrets,
      });
      if (!check.ok) {
        replyText = `${replyText}\n\n**Could not prepare direct factory edit:** ${check.errors.join(" ")}`.trim();
      } else {
        proposedDefEdit = {
          id: `def_${ulid().slice(0, 12).toLowerCase()}`,
          summary: parsed.definition_edit.summary,
          edits: check.resolvedEdits,
        };
        shouldAutoApplyDefEdit = config.pipelines.definition.auto_merge && parsed.definition_edit.auto_apply !== false;
      }
    }

    const pills = opts.live.snapshot().tool_pills;
    const assistantTurn: ChatTurn = {
      id: turnId, role: "assistant", actor: "chief-of-staff", at: new Date().toISOString(), text: replyText,
      ...(pills && pills.length > 0 ? { tool_summary: pills } : {}),
      ...(parsed.proposed_spec ? { proposed_spec: parsed.proposed_spec } : {}),
      ...(collected.records.length > 0 ? { artifacts: collected.records } : {}),
      ...(proposedDefEdit && !shouldAutoApplyDefEdit ? { proposed_definition_edit: proposedDefEdit } : {}),
      ...(parsed.operations && parsed.operations.length > 0 ? { operations: parsed.operations.map((o) => redactOperation(o, secrets)) } : {}),
    };

    const nextChat: ChatDoc = {
      ...withUser, updated_at: assistantTurn.at,
      spent_usd: Math.round((withUser.spent_usd + turnSpent) * 100) / 100,
      turns: [...withUser.turns, assistantTurn],
    };
    await opts.store.saveChat(nextChat);

    if (proposedDefEdit && shouldAutoApplyDefEdit) {
      await applyDefinitionEdit({
        gh: opts.gh, repoDir: opts.repoDir, store: opts.store, chat: nextChat,
        edit: proposedDefEdit, actor: opts.actor, secrets,
      });
    }
    if (parsed.launch) {
      await launchWorkItemFromSpec({
        gh: opts.gh, repoDir: opts.repoDir, store: opts.store, chat: nextChat, actor: opts.actor,
        spec: { version: 1, pipeline: parsed.launch.pipeline, title: parsed.launch.title, spec_markdown: parsed.launch.spec_markdown, ...(parsed.launch.candidates ? { candidates: parsed.launch.candidates } : {}) },
      });
    }
    if (nextChat.issue) {
      await opts.gh.send("POST", `repos/${opts.gh.repo}/issues/${nextChat.issue}/comments`, { body: replyText }).catch(() => undefined);
    }
    return nextChat;
  } finally {
    rmSync(scratchDir, { recursive: true, force: true });
  }
}

export async function runChiefOfStaff(opts: ChatRunOptions): Promise<void> {
  const store = new FactoryStore(opts.gh);
  const config = loadFactoryConfig(opts.repoDir);
  const apiKey = opts.anthropicApiKey ?? process.env["ANTHROPIC_API_KEY"] ?? "";

  const warmMs = opts.warmMsOverride ?? config.limits.chat_warm_minutes * 60_000;
  const heartbeatMs = opts.heartbeatMsOverride ?? 30_000;
  const pollMs = opts.pollMsOverride ?? 750;
  const MAX_TRIES = 3;
  const failures = new Map<string, number>();
  let warm: { live_ref: string; active_chat_id: string | null } | null = null;
  let beating: Promise<unknown> = Promise.resolve();
  const beat = (): Promise<unknown> => {
    if (!warm) return beating;
    const doc = { ...warm, heartbeat_at: new Date().toISOString(), actions_run_id: opts.actionsRunId ?? null };
    beating = beating.then(() => store.setWarmChat(doc)).catch(() => undefined);
    return beating;
  };
  const emptyChat = (id: string, title: string): ChatDoc => {
    const at = new Date().toISOString();
    return { schema: "chat/1", id, title, created_at: at, updated_at: at, spent_usd: 0, turns: [] };
  };

  /** Act on one inbox message. It is deleted only once its effect (or the failure notice) is saved. */
  const handleInboxItem = async (item: InboxRefItem, maxTries: number): Promise<void> => {
    const env: InboxEnvelope = item.envelope;
    if (env.kind !== "chat_turn" && env.kind !== "approve" && env.kind !== "apply_definition_edit" && env.kind !== "drop") return;
    let consumed = false;
    const consume = async (): Promise<void> => {
      await deleteInboxRef(opts.gh, item.ref);
      consumed = true;
    };
    try {
      if (env.kind === "drop") {
        await dropWorkItems({ gh: opts.gh, store, ids: env.work_items, why: env.why, actor: env.actor });
        await consume();
      } else if (env.kind === "approve") {
        const chat = (await store.readChat(env.chat_id)) ?? emptyChat(env.chat_id, env.spec.title);
        const state = await store.readState();
        const existing = state.open_items.find(
          (i) => i.chat_id === chat.id && i.title === env.spec.title && i.spec_version === env.spec.version && !isStoppedStatus(i.status),
        );
        if (!existing) await launchWorkItemFromSpec({ gh: opts.gh, repoDir: opts.repoDir, store, chat, spec: env.spec, actor: env.actor });
        await consume();
      } else if (env.kind === "apply_definition_edit") {
        const chat = (await store.readChat(env.chat_id)) ?? emptyChat(env.chat_id, env.edit.summary);
        const alreadyApplied = chat.turns.some(
          (t) => t.proposed_definition_edit?.id === env.edit.id && Boolean(t.proposed_definition_edit?.applied_pr || t.proposed_definition_edit?.applied_sha),
        );
        if (!alreadyApplied) {
          await applyDefinitionEdit({
            gh: opts.gh, repoDir: opts.repoDir, store, chat,
            edit: env.edit, actor: env.actor, secrets: apiKey ? [apiKey] : [],
          });
        }
        await consume();
      } else {
        const turnLive = new LivePublisher({
          gh: opts.gh, id: env.chat_id, kind: "chat", chatId: env.chat_id,
          budgetUsd: config.limits.chat_thread_usd, debounceMs: 1_000, actionsRunId: opts.actionsRunId ?? null,
        });
        if (warm) {
          warm = { live_ref: turnLive.refName, active_chat_id: env.chat_id };
          await beat();
        }
        try {
          await handleChatTurn({
            gh: opts.gh, store, repoDir: opts.repoDir, chatId: env.chat_id, actor: env.actor,
            text: env.text, ...(env.title ? { title: env.title } : {}), issue: env.issue ?? null,
            ...(env.attachments ? { attachments: env.attachments } : {}), anthropicApiKey: apiKey, live: turnLive,
            onUserSaved: consume,
          });
          // Some messages (a typed /approve) are acted on without being saved as a turn.
          if (!consumed) await consume();
        } finally {
          await turnLive.close().catch(() => undefined);
        }
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      process.stderr.write(`Chat error on ${item.ref}: ${msg}\n`);
      const tries = (failures.get(item.ref) ?? 0) + 1;
      failures.set(item.ref, tries);
      if (!consumed && tries < maxTries && !(err instanceof LaunchError)) return;
      const nowIso = new Date().toISOString();
      // A drop has no chat to tell: a failed one is logged and kept in the inbox to try again.
      if (env.kind === "drop") {
        if (!consumed && tries >= maxTries) await consume();
        return;
      }
      const asked = env.kind === "chat_turn" ? env.text : env.kind === "approve" ? env.spec.title : env.edit.summary;
      const cur = (await store.readChat(env.chat_id)) ?? emptyChat(env.chat_id, asked.slice(0, 80));
      await store.saveChat({
        ...cur,
        updated_at: nowIso,
        turns: [
          ...cur.turns,
          {
            id: `t_${ulid()}`, role: "assistant", actor: "chief-of-staff", at: nowIso,
            text: `Something went wrong: ${msg.slice(0, 300)}\n\nYou asked: "${asked.slice(0, 500)}". Please send it again.`,
          },
        ],
      });
      if (!consumed) await consume();
    }
  };

  // One-shot events: handle exactly what was sent, then exit. Only `warm` mode waits around.
  if (opts.mode !== "warm") {
    if (opts.mode === "turn" && opts.messageText && opts.chatId) {
      const live = new LivePublisher({
        gh: opts.gh, id: opts.chatId, kind: "chat", chatId: opts.chatId,
        budgetUsd: config.limits.chat_thread_usd, debounceMs: 1_500, actionsRunId: opts.actionsRunId ?? null,
      });
      try {
        await handleChatTurn({
          gh: opts.gh, store, repoDir: opts.repoDir, chatId: opts.chatId, actor: opts.actor,
          text: opts.messageText, issue: opts.issueNumber ?? null, anthropicApiKey: apiKey, live,
          ...(opts.requestedPipeline ? { requestedPipeline: opts.requestedPipeline } : {}),
        });
      } finally {
        await live.close().catch(() => undefined);
      }
      return;
    }
    const kind = opts.mode === "turn" ? "chat_turn" : opts.mode === "approve" ? "approve" : opts.mode === "drop" ? "drop" : "apply_definition_edit";
    if (opts.mode === "turn" && !opts.inboxId) return;
    const envelopes = await pollInboxEnvelopes(opts.gh);
    const match = envelopes.find((e) => e.envelope.kind === kind && (!opts.inboxId || e.envelope.id === opts.inboxId));
    if (match) await handleInboxItem(match, 1);
    return;
  }

  // A warm start may arrive with a placeholder instead of a chat. Only a real chat ID is ever saved.
  const openChatId = opts.chatId && /^chat_[0-9A-Za-z_-]{4,40}$/.test(opts.chatId) ? opts.chatId : null;
  const streamId = opts.chatId ?? `warm_${ulid().slice(0, 10).toLowerCase()}`;
  const live = new LivePublisher({
    gh: opts.gh, id: streamId, kind: "chat", chatId: openChatId,
    budgetUsd: config.limits.chat_thread_usd, debounceMs: 1_500, actionsRunId: opts.actionsRunId ?? null,
  });
  // A timer, so the heartbeat keeps going during a long reply.
  let timer: ReturnType<typeof setInterval> | undefined;
  try {
    warm = { live_ref: live.refName, active_chat_id: openChatId };
    await beat();
    timer = setInterval(() => void beat(), heartbeatMs);
    let lastActivity = Date.now();
    while (Date.now() - lastActivity < warmMs) {
      const items = await pollInboxEnvelopes(opts.gh);
      for (const item of items) {
        if (!["chat_turn", "approve", "apply_definition_edit", "drop"].includes(item.envelope.kind)) continue;
        await handleInboxItem(item, MAX_TRIES);
        lastActivity = Date.now();
      }
      await new Promise((r) => setTimeout(r, pollMs));
    }
  } finally {
    if (timer) clearInterval(timer);
    warm = null;
    await beating;
    await store.setWarmChat(null).catch(() => undefined);
    await live.close().catch(() => undefined);
  }
}
