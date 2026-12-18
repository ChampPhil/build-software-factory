/**
 * Canonical TypeScript types for the streamlined Software Factory.
 * Shared across @bsf/runner and @bsf/dashboard, matching the JSON schemas in /schema.
 */

import type { ChatOperation } from "./operations.js";

export type Pipeline = "product_work" | "gardening" | "hardening" | "definition" | "conflict";

export type GateVerdict = "pass" | "fail" | "skip" | "blocked";

export type RunMode = "standard" | "tournament" | "pr-revision" | "setup-trial" | "sandbox-repair" | "resume";

export type SessionPrivacy = "auto" | "always" | "never";

export type HarnessDriverId = "claude-code" | "codex" | "copilot" | "antigravity" | "opencode";

export type HarnessAuthMode = "subscription" | "api_key" | "github_token" | "self_hosted";

export type BillingMode = "api" | "subscription" | "credits";

export interface HarnessConfig {
  readonly driver: HarnessDriverId;
  readonly auth: HarnessAuthMode;
  readonly provider?: string;
  readonly base_url?: string;
  readonly max_ai_credits?: number;
}

/* ---------------------------------------------------------------- factory/3 */

export interface FactoryConfig {
  readonly schema: "factory/3";
  readonly harness?: HarnessConfig;
  readonly models: {
    readonly chief_of_staff: string;
    readonly builder: string;
    readonly verifier: string;
    readonly prose: string;
  };
  readonly budget: {
    readonly monthly_usd: number;
    readonly per_item_usd: number;
    readonly product_work_hard_stop_pct: number;
    /** No longer used. Accepted so existing settings files stay valid. */
    readonly monthly_actions_minutes?: number;
  };
  readonly pipelines: {
    readonly product_work: { readonly auto_merge: boolean };
    readonly gardening: { readonly auto_merge: boolean; readonly schedule: string };
    /** `schedule` is no longer used. Accepted so existing settings files stay valid. */
    readonly hardening: { readonly auto_merge: boolean; readonly schedule?: string };
    readonly definition: { readonly auto_merge: boolean };
    readonly conflict: { readonly auto_merge: boolean };
  };
  readonly limits: {
    readonly chat_thread_usd: number;
    readonly chat_warm_minutes: number;
    readonly max_attempts: number;
    readonly max_revisions: number;
    readonly step_time_budget_sec: number;
    readonly concurrency: { readonly max_runs: number };
    readonly files_per_tidy_pr: number;
    /** No longer used. Accepted so existing settings files stay valid. */
    readonly hardening_review_hours?: number;
  };
  /** No longer used. Accepted so existing settings files stay valid. */
  readonly sandbox?: {
    readonly amendments_auto_merge?: boolean;
  };
  readonly data: {
    /** No longer used. Accepted so existing settings files stay valid. */
    readonly location?: "same_repo";
    readonly sessions: SessionPrivacy;
  };
  /** No longer used. Accepted so existing settings files stay valid. */
  readonly triggers?: {
    readonly issue_comments?: boolean;
    readonly pr_reviews?: boolean;
    readonly ci_failures?: boolean;
  };
  /** No longer used. Accepted so existing settings files stay valid. */
  readonly enforcement?: {
    readonly mode: "enforce" | "advisory";
  };
  /** No longer used. Accepted so existing settings files stay valid. */
  readonly human_prs?: {
    readonly run_gates: boolean;
  };
}

/* ----------------------------------------------------------------- policy/1 */

export interface PolicyConfig {
  readonly schema: "policy/1";
  readonly trust: {
    readonly associations: readonly ("OWNER" | "MEMBER" | "COLLABORATOR")[];
    /** No longer used. Accepted so existing settings files stay valid. */
    readonly accept_label?: string;
    /** No longer used. Accepted so existing settings files stay valid. */
    readonly require_write_access?: boolean;
  };
  readonly paths: {
    readonly definition: readonly string[];
    readonly guardrails: readonly string[];
    readonly protected: readonly string[];
    readonly tests?: readonly string[];
  };
  readonly pipelines: Readonly<Record<Pipeline, {
    readonly may_change: readonly ("code" | "tests" | "guardrails:tighten" | "guardrails" | "definition" | "prose")[];
    /** No longer used. Accepted so existing settings files stay valid. */
    readonly requires?: "trusted_human_approval";
  }>>;
  /** No longer used. Accepted so existing settings files stay valid. */
  readonly sandbox_repairs?: "automatic" | "reviewed";
}

/* ---------------------------------------------------------------- sandbox/2 */

export interface SandboxService {
  readonly name: string;
  readonly image?: string;
  readonly command?: string;
  readonly port?: number;
  readonly env?: Readonly<Record<string, string>>;
  readonly ready: string;
  readonly timeout_sec?: number;
}

export interface SandboxDaemon {
  readonly name: string;
  readonly start: string;
  readonly ready: string;
  readonly port?: number;
  readonly cwd?: string;
  readonly env?: Readonly<Record<string, string>>;
  readonly timeout_sec?: number;
}

export interface SandboxCheck {
  readonly name: string;
  readonly command: string;
  readonly cwd?: string;
  readonly timeout_sec?: number;
}

export interface SandboxEnvVar {
  readonly name: string;
  readonly value?: string;
  readonly secret?: string;
  readonly why: string;
}

export interface SandboxRecipe {
  readonly schema: "sandbox/2";
  readonly runs_on: string | readonly string[];
  readonly setup: readonly string[];
  readonly services: readonly SandboxService[];
  readonly daemons: readonly SandboxDaemon[];
  readonly checks: readonly SandboxCheck[];
  readonly env: readonly SandboxEnvVar[];
  readonly egress: readonly string[];
  readonly cache_inputs: readonly string[];
  readonly caches: readonly string[];
  readonly seed?: string;
}

/* ------------------------------------------------------------- guardrails/2 */

export type GuardrailKind = "static" | "formal" | "runtime" | "prose";
export type GuardrailStatus = "active" | "proposed" | "disabled";

interface GuardrailBase {
  readonly id: string;
  readonly kind: GuardrailKind;
  readonly status: GuardrailStatus;
  readonly title: string;
  readonly why: string;
  readonly paths: readonly string[];
  readonly origin?: string;
}

export interface StaticGuardrail extends GuardrailBase {
  readonly kind: "static";
  readonly command: string;
  /**
   * Optional. A command that prints one violation per line as `path:line: message`
   * (the `:line` is optional). It lets old violations be recorded in baselines.json
   * and only ever go down. A rule without it passes or fails on `command` alone.
   */
  readonly count_command?: string;
  readonly bad_example: string;
  readonly good_example: string;
}

export interface FormalGuardrail extends GuardrailBase {
  readonly kind: "formal";
  readonly command: string;
  readonly seeded_violation_command: string;
  readonly time_limit_s?: number;
}

export interface RuntimeGuardrail extends GuardrailBase {
  readonly kind: "runtime";
  readonly check: string;
}

export interface ProseGuardrail extends GuardrailBase {
  readonly kind: "prose";
  readonly rule: string;
  readonly bad_example?: string;
  readonly good_example?: string;
}

export type GuardrailEntry = StaticGuardrail | FormalGuardrail | RuntimeGuardrail | ProseGuardrail;

export interface GuardrailList {
  readonly schema: "guardrails/2";
  readonly guardrails: readonly GuardrailEntry[];
}

/* ------------------------------------------------------------- baselines/1 */

/** The violations a rule is allowed to still have, per file. They can only go down. */
export interface BaselineRule {
  /** All allowed violations of this rule. When `by_file` is present it is their sum. */
  readonly count: number;
  /** What `count` was when the rule was first baselined. Never changes, so progress can be shown. */
  readonly initial?: number;
  readonly recorded_at?: string;
  readonly by_file?: Readonly<Record<string, number>>;
  /** Older files may name the tool that counted. Not used by the gate. */
  readonly native?: string;
  /** Older files may mark a finished rule. A retired rule is strict. */
  readonly retired?: boolean;
}

export interface BaselinesFile {
  readonly schema: "baselines/1";
  readonly rules: Readonly<Record<string, BaselineRule>>;
}

/* ------------------------------------------------------------------- chat/1 */

export interface ToolSummaryPill {
  readonly tool: string;
  readonly label: string;
}

export interface ProposedSpec {
  readonly version: number;
  readonly pipeline: Pipeline;
  readonly title: string;
  readonly spec_markdown: string;
  readonly candidates?: 1 | 2;
}

export type ChatAttachmentKind = "image" | "video" | "audio" | "document" | "code" | "data" | "file";

export interface ChatAttachment {
  readonly name: string;
  readonly mime: string;
  readonly size: number;
  readonly path: string;
  readonly kind: ChatAttachmentKind;
  readonly title?: string;
}

export interface PipelineResultCard {
  readonly work_item_id: string;
  readonly run_id: string;
  readonly pipeline: Pipeline;
  readonly title: string;
  readonly outcome: "passed" | "failed" | "blocked" | "escalated";
  readonly pr?: number | null;
  readonly gates: GateSummary;
  readonly cost_usd: number;
  readonly duration_sec: number;
  readonly summary: string;
  readonly media?: readonly ProofMedia[];
}

export interface DefinitionEditFile {
  readonly path: string;
  readonly content: string;
  readonly previous_content?: string;
}

export interface ProposedDefinitionEdit {
  readonly id: string;
  readonly summary: string;
  readonly edits: readonly DefinitionEditFile[];
  readonly applied_pr?: number | null;
  readonly applied_sha?: string | null;
  readonly auto_applied?: boolean;
}

export interface ChatTurn {
  readonly id: string;
  readonly role: "user" | "assistant";
  readonly actor: string;
  readonly at: string;
  readonly text: string;
  readonly tool_summary?: readonly ToolSummaryPill[];
  readonly proposed_spec?: ProposedSpec;
  readonly launched_work_item?: string;
  readonly attachments?: readonly ChatAttachment[];
  readonly artifacts?: readonly ChatAttachment[];
  readonly pipeline_result?: PipelineResultCard;
  readonly proposed_definition_edit?: ProposedDefinitionEdit;
  /** What the chief asks to be done for the person (comment, merge, stop...). The person's browser carries these out. */
  readonly operations?: readonly ChatOperation[];
}

export interface ChatDoc {
  readonly schema: "chat/1";
  readonly id: string;
  readonly title: string;
  readonly issue?: number | null;
  readonly created_at: string;
  readonly updated_at: string;
  readonly spent_usd: number;
  readonly turns: readonly ChatTurn[];
}

/* -------------------------------------------------------------- work-item/2 */

/**
 * A usage limit a subscription tool reported, filled by each harness driver from its own tool's output.
 * `resetsAt` is when the tool says it works again, or null when the tool did not say.
 * `kind` tells a short burst (try again soon) from a usage window (the allowance resets later); absent when the tool does not say.
 */
export interface UsageLimit {
  readonly resetsAt: string | null;
  readonly kind?: "burst" | "window";
}

/** What a paused work item remembers so it can carry on by itself. */
export interface PausedInfo {
  /** When the factory tries again; null when the tool did not say, so the gaps grow (1, 2, 4, 8 hours). */
  readonly until: string | null;
  /** One plain sentence for the person, with no raw error text. */
  readonly reason_plain: string;
  /** How many times the limit stopped this work without progress in between. */
  readonly hits: number;
  readonly first_hit_at: string;
}

export type WorkItemStatus =
  | "proposed"
  | "queued"
  | "running"
  | "pr_open"
  | "merged"
  | "blocked"
  | "escalated"
  | "dropped";

/** A run that stopped without a result. Approving its plan again starts a new one. */
export function isStoppedStatus(status: string): boolean {
  return status === "escalated" || status === "blocked" || status === "dropped";
}

export interface WorkItemDoc {
  readonly schema: "work-item/2";
  readonly id: string;
  readonly pipeline: Pipeline;
  readonly status: WorkItemStatus;
  readonly title: string;
  readonly chat_id?: string | null;
  readonly issue: number | null;
  readonly pr: number | null;
  readonly branch: string | null;
  readonly spec_markdown: string;
  readonly spec_version: number;
  readonly candidates?: 1 | 2;
  readonly latest_session_run_id?: string | null;
  readonly builder_session_id?: string | null;
  readonly revisions?: number;
  /** How a request held back for a free slot starts when its turn comes. */
  readonly dispatch_mode?: "standard" | "tournament" | "pr-revision" | "resume";
  readonly agreed_at: string | null;
  readonly attempts: number;
  readonly spent_usd: number;
  readonly blocked_reason: string | null;
  /**
   * The raw detail behind `blocked_reason`, already redacted. `blocked_reason` is one plain sentence a person reads;
   * this is for a "show details" fold only and may hold command lines or tool output.
   */
  readonly blocked_detail?: string | null;
  readonly waiting: string | null;
  /**
   * Set while the factory waits for a usage limit to reset and then carries on by itself. The item keeps its
   * session, branch and draft pull request. `waiting` holds the same plain sentence for screens that only show `waiting`.
   */
  readonly paused?: PausedInfo;
  /** Set when this work was built on top of another open pull request: its number and branch, so the new one opens against that branch. */
  readonly stacked_on?: { readonly pr: number; readonly branch: string };
  /** Set when the sandbox failed under this request: where the fix stands. `waiting` or `blocked_reason` says it in words. */
  readonly repair?: { readonly state: "fixing" | "fixed" | "gave_up"; readonly attempt: number; readonly of: number };
  readonly created_at: string;
  readonly updated_at: string;
}

/* -------------------------------------------------------------------- run/2 */

export type ProofMediaKind = "video" | "image" | "text" | "json" | "svg" | "cast" | "jsx";

export interface ProofMedia {
  readonly name: string;
  readonly kind: ProofMediaKind;
  readonly path: string;
  readonly role: "builder" | "verifier" | "presenter";
  readonly caption?: string;
  /** Bytes, so a card can say how big the file is. */
  readonly size?: number;
}

export interface GateSummary {
  readonly static: GateVerdict;
  readonly formal: GateVerdict;
  readonly prose: GateVerdict;
  readonly verifier: GateVerdict;
}

export interface SandboxEditRecord {
  readonly label: "for_this_check" | "sandbox_is_wrong";
  readonly why: string;
  readonly changes: Readonly<Record<string, string>>;
  readonly at: string;
}

export interface RunAttempt {
  readonly attempt: number;
  readonly candidate?: "A" | "B";
  readonly builder_report: string;
  readonly builder_complete: boolean;
  readonly owner_setup_needed?: string | null;
  readonly gates: GateSummary;
  readonly verifier_verdict: "pass" | "fail" | "blocked" | "skip";
  readonly verifier_breakdown: string;
  readonly steer_notes_delivered?: readonly string[];
  readonly media: readonly ProofMedia[];
  readonly trajectories: {
    readonly builder?: string;
    readonly builder_b?: string;
    readonly verifier?: string;
  };
  readonly builder_session_blob?: string | null;
  readonly cost_usd: number;
  readonly duration_sec: number;
}

export interface RunDoc {
  readonly schema: "run/2";
  readonly id: string;
  readonly work_item: string;
  readonly pipeline: Pipeline;
  readonly mode?: RunMode;
  readonly pr: number | null;
  readonly issue: number | null;
  readonly head_sha: string | null;
  readonly actions_run_id: number | null;
  readonly started_at: string;
  readonly ended_at: string | null;
  readonly duration_sec: number;
  readonly cost_usd: number;
  readonly outcome: "passed" | "failed" | "blocked" | "running" | "cancelled" | "paused";
  readonly winner_candidate?: "A" | "B" | null;
  readonly gates: GateSummary;
  readonly attempts: readonly RunAttempt[];
  readonly sandbox_edits: readonly SandboxEditRecord[];
  readonly media_commit_sha?: string | null;
  readonly harness_driver?: HarnessDriverId;
  readonly billing_mode?: BillingMode;
}

/* ------------------------------------------------------------------ state/1 */

export interface StateChatSummary {
  readonly id: string;
  readonly title: string;
  readonly issue?: number | null;
  readonly updated_at: string;
  readonly spent_usd: number;
  readonly active_work_item?: string | null;
  readonly last_preview?: string;
}

export interface StateRunSummary {
  readonly id: string;
  readonly work_item: string;
  readonly pipeline: Pipeline;
  readonly title: string;
  readonly pr: number | null;
  readonly outcome: RunDoc["outcome"];
  readonly cost_usd: number;
  readonly duration_sec: number;
  readonly started_at: string;
  readonly ended_at: string | null;
  readonly gates: GateSummary;
  readonly harness_driver?: HarnessDriverId;
  readonly billing_mode?: BillingMode;
}

export interface StateWarmChat {
  readonly live_ref: string;
  readonly check_run_id?: number | null;
  readonly heartbeat_at: string;
  readonly actions_run_id?: number | null;
  readonly active_chat_id?: string | null;
}

/**
 * An upgrade of the factory that only a person's own sign-in can finish, because it changes
 * workflow files and the factory's app is not allowed to write those. The automatic upgrade has
 * already done everything else.
 */
export interface StateWorkflowUpdate {
  /** The release the workflow files come from, such as "1.2.0". */
  readonly version: string;
  /** The factory's own repository, owner/name. */
  readonly upstream: string;
  /** The release tag the files are read from. */
  readonly ref: string;
  /** The workflow files that differ, such as ".github/workflows/factory-work.yml". */
  readonly files: readonly string[];
  readonly noticed_at: string;
}

export interface StateDoc {
  readonly schema: "state/1";
  readonly updated_at: string;
  readonly recent_chats: readonly StateChatSummary[];
  readonly open_items: readonly WorkItemDoc[];
  readonly recent_runs: readonly StateRunSummary[];
  readonly merge_queue: readonly number[];
  readonly warm_chat: StateWarmChat | null;
  /** Set while an upgrade waits for a person to finish its workflow files. Absent when nothing waits. */
  readonly workflow_update?: StateWorkflowUpdate;
  readonly metrics: {
    readonly runs_30d: number;
    readonly merged_30d: number;
    readonly merged_without_edits_30d: number;
    readonly total_cost_usd_30d: number;
    readonly avg_duration_sec_30d: number;
  };
}

/* ------------------------------------------------------------------- live/2 */

export interface LiveLine {
  readonly at: string;
  readonly kind: "stage" | "tool" | "thinking" | "text" | "steer" | "gate" | "error";
  readonly text: string;
  readonly tool?: string;
}

/** The steps of a run, in order, as the runner does them. */
export type LiveStep = "sandbox" | "build" | "check";

export interface LiveDoc {
  readonly schema: "live/2";
  readonly id: string;
  readonly kind: "chat" | "work";
  readonly work_item?: string | null;
  readonly chat_id?: string | null;
  readonly stage: string;
  /** Which step of the run is going. Work runs only. */
  readonly step?: LiveStep;
  readonly pipeline?: Pipeline;
  readonly started_at?: string;
  readonly attempt?: number;
  readonly max_attempts?: number;
  readonly spent_usd: number;
  readonly budget_usd: number;
  readonly updated_at: string;
  readonly streaming_markdown?: string;
  readonly tool_pills?: readonly ToolSummaryPill[];
  readonly lines: readonly LiveLine[];
  readonly actions_run_id?: number | null;
  readonly check_run_id?: number | null;
}

/* -------------------------------------------------------------------- inbox */

export type InboxEnvelope =
  | {
      readonly id: string;
      readonly kind: "chat_turn";
      readonly chat_id: string;
      readonly actor: string;
      readonly text: string;
      readonly title?: string;
      readonly issue?: number | null;
      readonly attachments?: readonly ChatAttachment[];
      readonly at: string;
    }
  | {
      readonly id: string;
      readonly kind: "steer";
      readonly run_id: string;
      readonly actor: string;
      readonly note: string;
      readonly at: string;
    }
  | {
      readonly id: string;
      readonly kind: "approve";
      readonly chat_id: string;
      readonly spec: ProposedSpec;
      readonly actor: string;
      readonly at: string;
    }
  | {
      readonly id: string;
      readonly kind: "apply_definition_edit";
      readonly chat_id: string;
      readonly edit: ProposedDefinitionEdit;
      readonly actor: string;
      readonly at: string;
    }
  | {
      /** A person dropped these requests from the dashboard: stop the work, close the pull requests. */
      readonly id: string;
      readonly kind: "drop";
      readonly work_items: readonly string[];
      readonly why: string;
      readonly actor: string;
      readonly at: string;
    };

/* --------------------------------------------------- freehand agent outputs */

export interface BuilderResult {
  readonly complete: boolean;
  readonly report: string;
  readonly owner_setup_needed?: string | null;
}

export interface VerifierResult {
  readonly verdict: "pass" | "fail" | "blocked";
  readonly breakdown: string;
  readonly winner?: "A" | "B" | null;
  readonly owner_setup_needed?: string | null;
}

export interface TrajectoryEvent {
  readonly at: string;
  readonly turn: number;
  readonly role: "builder" | "verifier" | "chief_of_staff" | "prose";
  readonly kind: "thinking" | "text" | "tool_use" | "tool_result" | "steer" | "usage";
  readonly text?: string;
  readonly tool?: string;
  readonly input?: unknown;
  readonly is_error?: boolean;
  readonly tokens_in?: number;
  readonly tokens_out?: number;
  readonly cache_read?: number;
  readonly cache_write?: number;
  readonly cost_usd?: number;
}
