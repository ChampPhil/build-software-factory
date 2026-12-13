import { tierAtLeast, type Dependency, type SandboxManifest } from "./sandbox.js";

/**
 * The policy check for a repair that the factory wants to merge automatically.
 *
 * The sandbox is protected because it decides what an agent may reach. An
 * amendment is let through without a person only when it cannot widen that:
 * it changes nothing outside .factory/sandbox/, adds no host to egress and
 * no secret to the environment, and its trial reached at least the tier and
 * proved at least the dependencies main's sandbox did. Anything else waits
 * for a person, who is told which condition stopped it.
 */

export interface LandInput {
  readonly mode: "automatic" | "reviewed";
  readonly files: readonly string[];
  readonly main: SandboxManifest | null;
  readonly candidate: SandboxManifest;
  /**
   * The browser runs outside the agent's firewall (factory.yaml
   * `sandbox.open_network`, on by default), so a host added to egress
   * reaches nothing the browser could not already; it does not stop a merge.
   */
  readonly openNetwork?: boolean;
  /**
   * A new secret passed into the sandbox waits for a person (factory.yaml
   * `sandbox.secrets_guard`, on by default). Off, it does not.
   */
  readonly secretsGuard?: boolean;
}

export function landBlockers(i: LandInput): readonly string[] {
  const out: string[] = [];
  if (i.mode === "reviewed") out.push("the factory is set to review every sandbox repair");
  const outside = i.files.filter((f) => !f.startsWith(".factory/sandbox/"));
  if (outside.length > 0) out.push(`it changes files outside .factory/sandbox/: ${outside.slice(0, 5).join(", ")}`);
  if (i.main === null) {
    out.push("there is no sandbox on main to compare it with");
    return out;
  }
  const egress = new Set(((i.main as { egress?: string[] }).egress ?? []).map((h) => h.toLowerCase()));
  const newHosts = ((i.candidate as { egress?: string[] }).egress ?? []).filter((h) => !egress.has(h.toLowerCase()));
  if (newHosts.length > 0 && i.openNetwork !== true) out.push(`it lets the sandbox reach new hosts: ${newHosts.join(", ")}`);
  const secrets = new Set(i.main.env.filter((v) => v.secret !== undefined).map((v) => v.secret));
  const newSecrets = i.candidate.env.filter((v) => v.secret !== undefined && !secrets.has(v.secret)).map((v) => v.secret ?? "");
  if (newSecrets.length > 0 && i.secretsGuard !== false) out.push(`it needs secrets main's sandbox does not: ${newSecrets.join(", ")}`);
  if (!tierAtLeast(i.candidate.tier, i.main.tier)) {
    out.push(`its trial reached ${i.candidate.tier}, below main's ${i.main.tier}`);
  }
  const proven = (deps: readonly Dependency[] | undefined): Set<string> =>
    new Set((deps ?? []).filter((d) => d.proven === true).map((d) => d.name.toLowerCase()));
  const now = proven(i.candidate.dependencies);
  const lost = [...proven(i.main.dependencies)].filter((n) => !now.has(n));
  if (lost.length > 0) out.push(`it no longer proves what main's sandbox did: ${lost.join(", ")}`);
  if (i.main.sign_in !== undefined && i.candidate.sign_in === undefined) out.push("it loses the signed-in session main's sandbox has");
  return out;
}

/**
 * What an amendment changes, in one line a person can judge it by.
 *
 * @param main - the sandbox on the default branch
 * @param candidate - the amended sandbox
 * @param runUrl - the boot that trialled it, when known
 */
export function amendmentSummary(main: SandboxManifest | null, candidate: SandboxManifest, runUrl: string | null = null): string {
  const hosts = (m: SandboxManifest | null) => new Set(((m as { egress?: string[] } | null)?.egress ?? []).map((h) => h.toLowerCase()));
  const secrets = (m: SandboxManifest | null) => new Set((m?.env ?? []).filter((v) => v.secret !== undefined).map((v) => v.secret));
  const newHosts = [...hosts(candidate)].filter((h) => !hosts(main).has(h)).length;
  const newSecrets = [...secrets(candidate)].filter((s) => !secrets(main).has(s)).length;
  const services = candidate.services.length - (main?.services.length ?? 0);
  const parts = [
    newHosts === 0 ? "no new outbound hosts" : `adds ${newHosts} outbound host${newHosts === 1 ? "" : "s"}`,
    newSecrets === 0 ? "no new secrets" : `needs ${newSecrets} new secret${newSecrets === 1 ? "" : "s"}`,
    ...(services > 0 ? [`adds ${services} service${services === 1 ? "" : "s"}`] : []),
    `its boot reached ${candidate.tier}${main === null ? "" : ` (main: ${main.tier})`}`,
  ];
  return `${parts.join("; ")}${runUrl === null ? "" : ` (${runUrl})`}`;
}
