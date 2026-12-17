import type { UsageLimit, BillingMode, HarnessAuthMode, HarnessConfig, HarnessDriverId, LiveLine, TrajectoryEvent } from "@bsf/shared";

export interface HarnessSteerNote {
  readonly id: string;
  readonly note: string;
}

export interface HarnessRunOptions {
  readonly role: "builder" | "verifier" | "chief_of_staff";
  readonly model: string;
  readonly prompt: string;
  readonly systemPrompt?: string;
  readonly workspaceDir: string;
  readonly homeDir: string;
  readonly outDir: string;
  readonly budgetUsd: number;
  readonly initialSpentUsd?: number;
  readonly resumeSessionId?: string | null;
  readonly readOnly?: boolean;
  readonly timeoutMs?: number;
  readonly omitThinking?: boolean;
  readonly budgetFile?: string;
  readonly extraEnv?: Readonly<Record<string, string>>;
  readonly forbiddenSecrets?: readonly string[];
  readonly pollSteer?: () => Promise<readonly HarnessSteerNote[]>;
  readonly onSteerDelivered?: (note: HarnessSteerNote) => void | Promise<void>;
  readonly onLiveEvent?: (event: LiveLine, spentUsd: number) => void;
  readonly signal?: AbortSignal;
}

export interface HarnessRunOutput {
  readonly exitCode: number;
  readonly sessionId: string | null;
  readonly finalText: string;
  readonly stderr: string;
  readonly timedOut: boolean;
  readonly spentUsd: number;
  readonly deliveredSteers: readonly string[];
  readonly trajectory: readonly TrajectoryEvent[];
  readonly trajectoryGz: Buffer;
  /**
   * Set when the tool stopped because a usage limit was reached, filled by the driver from its own tool's output.
   * Absent when no limit was hit.
   */
  readonly limit?: UsageLimit;
}

export interface OneShotTextOptions {
  readonly systemPrompt: string;
  readonly userPrompt: string;
  readonly model: string;
  readonly maxTokens?: number;
  readonly timeoutMs?: number;
  readonly cwd?: string;
  readonly fetchImpl?: typeof fetch;
}

export interface ResolvedHarness {
  readonly config: HarnessConfig;
  readonly driver: HarnessDriverId;
  readonly auth: HarnessAuthMode;
  readonly provider: string;
  readonly billingMode: BillingMode;
  /** Host-side auth value (API key, OAuth token, or base64 auth.json); empty for github_token / self_hosted. */
  readonly authSecret: string;
  /** Human-readable display name, e.g. "Claude Code (subscription)" or "OpenRouter (opencode)". */
  readonly label: string;
}

export interface HarnessDriver {
  readonly id: HarnessDriverId;
  readonly binaryName: string;
  readonly installCommand: string;
  runSession(resolved: ResolvedHarness, opts: HarnessRunOptions): Promise<HarnessRunOutput>;
  runOneShot(resolved: ResolvedHarness, opts: OneShotTextOptions): Promise<string>;
}

export interface ProviderPreset {
  readonly id: string;
  readonly label: string;
  readonly defaultDriver: HarnessDriverId;
  readonly envVar: string;
  readonly opencodePrefix: string;
  readonly defaultModels: {
    readonly chief_of_staff: string;
    readonly builder: string;
    readonly verifier: string;
    readonly prose: string;
  };
  readonly requiresBaseUrl?: boolean;
  readonly docsUrl: string;
}

export interface DetectedHarness {
  readonly id: HarnessDriverId | "cursor" | "windsurf" | "cline" | "zed" | "aider" | "unknown";
  readonly label: string;
  readonly supportedNative: boolean;
  readonly activeInEnv: boolean;
  readonly cliInstalled: boolean;
  readonly localAuthFound: boolean;
  readonly detail: string;
}
