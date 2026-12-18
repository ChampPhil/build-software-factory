import type { TrajectoryEvent } from "@bsf/shared";
import { startLlmProxy, type RunningProxy } from "../proxy/llm-proxy.js";
import { buildProviderRoute, modelPriceProblem, type ProviderRoute } from "../proxy/routes.js";
import type { ProxyRoute } from "../proxy/types.js";
import { exportTrajectoryGz } from "./common.js";
import { PROVIDER_PRESETS } from "./providers.js";
import type { HarnessRunOptions, HarnessRunOutput } from "./types.js";

/**
 * API-key runs of every harness go through one local proxy. The proxy holds the real key, counts what every call
 * costs from the usage the service reports, and refuses calls once the allowance is spent. The agent holds only the
 * proxy's own token, which opens nothing outside this machine.
 */
export async function startMeteredProxy(opts: HarnessRunOptions, routes: readonly ProxyRoute[], extraSecrets: readonly string[] = []): Promise<RunningProxy> {
  return startLlmProxy({
    routes,
    role: opts.role,
    budgetUsd: opts.budgetUsd,
    billingMode: "api",
    ...(opts.initialSpentUsd !== undefined ? { initialSpentUsd: opts.initialSpentUsd } : {}),
    secrets: [...extraSecrets, ...(opts.forbiddenSecrets ?? [])],
    ...(opts.omitThinking !== undefined ? { omitThinking: opts.omitThinking } : {}),
    ...(opts.budgetFile ? { budgetFile: opts.budgetFile } : {}),
    ...(opts.onLiveEvent ? { onLiveEvent: opts.onLiveEvent } : {}),
  });
}

/**
 * The run options the tool's own output parser gets. The proxy tells the live feed what the agent does, so the parser
 * stays quiet about that, and only passes on the line it alone knows: that an owner's note reached the agent.
 */
export function withoutLiveFeed(opts: HarnessRunOptions): HarnessRunOptions {
  const { onLiveEvent, ...rest } = opts;
  if (!onLiveEvent) return rest;
  return { ...rest, onLiveEvent: (event, spentUsd) => { if (event.kind === "steer") onLiveEvent(event, spentUsd); } };
}

/** The finished run: spend and trajectory come from what the proxy counted on the wire, not from what the tool printed. */
export function withProxyAccounting(out: HarnessRunOutput, proxy: RunningProxy): HarnessRunOutput {
  const steers = out.trajectory.filter((e) => e.kind === "steer");
  const trajectory: TrajectoryEvent[] = [...proxy.trajectory(), ...steers];
  return { ...out, spentUsd: proxy.spentUsd(), trajectory, trajectoryGz: exportTrajectoryGz(trajectory) };
}

// Names that can hold a real credential. In an API-key run they may hold only the proxy's token.
const KEY_ENV_NAMES = new Set([
  ...PROVIDER_PRESETS.map((p) => p.envVar),
  "OPENAI_API_KEY", "ANTHROPIC_API_KEY", "ANTHROPIC_AUTH_TOKEN", "GEMINI_API_KEY", "GOOGLE_API_KEY", "GOOGLE_GENERATIVE_AI_API_KEY",
  "GOOGLE_APPLICATION_CREDENTIALS", "COPILOT_GITHUB_TOKEN", "COPILOT_PROVIDER_API_KEY", "GITHUB_TOKEN", "GH_TOKEN", "GITHUB_PAT",
  "AWS_ACCESS_KEY_ID", "AWS_SECRET_ACCESS_KEY", "AWS_SESSION_TOKEN", "AWS_BEARER_TOKEN_BEDROCK",
  "AZURE_API_KEY", "AZURE_OPENAI_API_KEY", "CODEX_API_KEY", "CLAUDE_CODE_OAUTH_TOKEN",
].map((n) => n.toUpperCase()));

/**
 * Stops a run before it starts if the agent's environment could hold a real key: by name (a known credential
 * variable holding anything but the proxy's token) or by value (any variable that contains a secret the host knows).
 */
export function assertProxyOnlyEnv(env: Readonly<Record<string, string>>, proxyToken: string, secrets: readonly string[]): void {
  for (const [k, v] of Object.entries(env)) {
    if (KEY_ENV_NAMES.has(k.toUpperCase()) && v !== proxyToken) {
      throw new Error(`Refusing to start: the agent's environment has ${k}, which could be a real key. In an API-key run the agent may only hold the proxy's own token.`);
    }
    for (const s of secrets) {
      if (s.length >= 6 && v.includes(s)) throw new Error(`Refusing to start: a secret value was found in the agent's environment variable ${k}.`);
    }
  }
}

/** The text of every file the agent's tool will read from its scratch folders must hold no real key either. */
export function assertNoSecretIn(label: string, text: string, secrets: readonly string[]): void {
  for (const s of secrets) {
    if (s.length >= 6 && text.includes(s)) throw new Error(`Refusing to start: a real key was about to be written into ${label}.`);
  }
}

/**
 * Gets a provider ready to run with an API key: builds its proxy route (holding the real key) and checks that the
 * model has a price. Anything the factory cannot count stops here with a plain sentence, before any money can move.
 */
export function meteredProviderRoute(
  providerId: string,
  realKey: string,
  opts: { readonly prefix: string; readonly baseUrl?: string; /** The model to check, when its name is the one the service sees. */ readonly model?: string },
): ProviderRoute {
  const built = buildProviderRoute(providerId, realKey, { prefix: opts.prefix, ...(opts.baseUrl ? { baseUrl: opts.baseUrl } : {}) });
  if ("error" in built) throw new Error(built.error);
  if (opts.model) {
    const problem = modelPriceProblem(providerId, opts.model);
    if (problem) throw new Error(problem);
  }
  return built;
}
