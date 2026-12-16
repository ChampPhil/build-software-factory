import { execFileSync } from "node:child_process";
import { loadGuardrails, runFormalGuardrails, runProseGuardrails, runStaticGuardrails } from "../guardrails/engine.js";
import { hasHarnessAuth, resolveHarness } from "../harness/index.js";
import { loadSandboxRecipe, parseSandboxSecretsEnv, SandboxSupervisor } from "../sandbox/supervisor.js";
import { loadFactoryConfig } from "../state/store.js";

export interface LocalCheckResult {
  readonly ok: boolean;
  readonly summary: string;
}

function changedFilesFromGit(repoDir: string): string[] {
  try {
    const out = execFileSync("git", ["diff", "--name-only", "HEAD"], { cwd: repoDir, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });
    const untracked = execFileSync("git", ["ls-files", "--others", "--exclude-standard"], { cwd: repoDir, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });
    return [...new Set([...out.split(/\r?\n/), ...untracked.split(/\r?\n/)].filter(Boolean))];
  } catch { return []; }
}

export async function runCheckLocal(opts: { readonly repoDir: string; readonly includeProse?: boolean; readonly anthropicApiKey?: string }): Promise<LocalCheckResult> {
  const changed = changedFilesFromGit(opts.repoDir);
  const recipe = loadSandboxRecipe(opts.repoDir);
  const guardrails = loadGuardrails(opts.repoDir);
  const supervisor = new SandboxSupervisor(opts.repoDir, recipe, parseSandboxSecretsEnv(process.env["FACTORY_SANDBOX_ENV"]));
  const lines: string[] = [];
  let ok = true;

  const checks = await supervisor.runChecks(opts.repoDir);
  for (const r of checks.results) {
    lines.push(`${r.result.code === 0 ? "PASS" : "FAIL"}  check:${r.check.name}${r.flaky ? " (passed on rerun)" : ""}`);
    if (r.result.code !== 0) { ok = false; lines.push((r.result.stderr || r.result.stdout).trim().slice(0, 800)); }
  }
  const staticRes = await runStaticGuardrails(opts.repoDir, changed, guardrails, supervisor.sandboxEnv, supervisor.secrets);
  for (const f of staticRes.failures) { ok = false; lines.push(`FAIL  static:${f.id} (${f.title})\n${f.detail}`); }
  if (staticRes.ok) lines.push(staticRes.ran > 0 ? `PASS  guardrails:static (${staticRes.ran})` : "SKIP  guardrails:static (no static rules apply to these files)");

  const formalRes = await runFormalGuardrails(opts.repoDir, changed, guardrails, supervisor.sandboxEnv, supervisor.secrets);
  for (const f of formalRes.failures) { ok = false; lines.push(`FAIL  formal:${f.id} (${f.title})\n${f.detail}`); }
  if (formalRes.ok && formalRes.ran > 0) lines.push(`PASS  guardrails:formal (${formalRes.ran})`);

  if (opts.includeProse) {
    const cfg = loadFactoryConfig(opts.repoDir);
    const harness = resolveHarness(cfg, process.env, opts.anthropicApiKey);
    if (hasHarnessAuth(harness)) {
      const proseRes = await runProseGuardrails({ repoDir: opts.repoDir, changedFiles: changed, list: guardrails, harness, model: cfg.models.prose });
      for (const f of proseRes.failures) { ok = false; lines.push(`FAIL  prose:${f.id} (${f.title})\n${f.detail}`); }
      if (proseRes.ok && proseRes.ran > 0) lines.push(`PASS  guardrails:prose (${proseRes.ran})`);
    } else lines.push("SKIP  guardrails:prose (run ./.factory/bin/bsf connect to enable)");
  }
  return { ok, summary: lines.join("\n") };
}
