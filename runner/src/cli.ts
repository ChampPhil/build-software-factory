#!/usr/bin/env node
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { execFileSync } from "node:child_process";
import type { HarnessAuthMode, HarnessDriverId, Pipeline, RunMode } from "@bsf/shared";
import { GitHub } from "./lib/github.js";
import { loadStoredPrices, refreshPrices, stalePriceNotice } from "./lib/price-refresh.js";
import { mintInstallationToken, tokenSource } from "./lib/app-token.js";
import { SCHEMA_DIR, SURFACE_FILE } from "./lib/schema.js";
import { compareSurface, readFrozen, surfaceForDirectory, uncoveredBreaking, writeFrozen } from "./commands/schema-freeze.js";
import { markWorkItemAborted, runWorkSupervisor } from "./work/work-loop.js";
import { renderPrBody } from "./work/pr-body.js";
import { wasHandedOff } from "./work/run-result.js";
import { runPrPresenter } from "./work/pr-presenter.js";
import { runChiefOfStaff } from "./chat/chief-of-staff.js";
import { runCheckLocal } from "./commands/check-local.js";
import { sendToFactory } from "./commands/send-to-factory.js";
import { runConnectCommand, runHarnessSmokeTest } from "./commands/connect.js";
import { ensureHarnessCli, hasHarnessAuth, resolveHarness } from "./harness/index.js";
import { handleMainlineCiFailure, handleMainlinePush, handlePrReviewRevision, runCheckPrClear, runCheckPrPolicy } from "./commands/check-pr.js";
import { planOutput, planSandbox } from "./sandbox/plan.js";
import { jobForCron, runScheduleJob, sandboxFilesTouched, type ScheduleJob } from "./commands/schedule.js";
import { loadBaselines } from "./guardrails/baseline.js";
import { loadGuardrails, recordBaseline, runFormalGuardrails, runProseGuardrails, runStaticGuardrails, writeGuardrailsWithCopy } from "./guardrails/engine.js";
import { loadSandboxRecipe, parseSandboxSecretsEnv, SandboxSupervisor } from "./sandbox/supervisor.js";
import { FactoryStore, loadFactoryConfig, loadPolicyConfig } from "./state/store.js";
import { readIssueEvent } from "./chat/issue-event.js";
import {
  forgetSaid,
  installLocalHook,
  learnFromPastSessions,
  readSent,
  renderLocalCorrections,
  renderSent,
  saidPath,
  syncMemexCorrections,
  type SharedCorrection,
  uploadCorrection,
  uninstallLocalHook,
} from "./local/memex-sync.js";

const VERSION = "1.0.0";

interface ParsedArgs {
  readonly positionals: string[];
  readonly flags: Record<string, string | boolean>;
}

function parseArgs(argv: readonly string[]): ParsedArgs {
  const positionals: string[] = [];
  const flags: Record<string, string | boolean> = {};
  for (let i = 0; i < argv.length; i++) {
    const cur = argv[i]!;
    if (cur.startsWith("--")) {
      const eq = cur.indexOf("=");
      if (eq > 0) {
        flags[cur.slice(2, eq)] = cur.slice(eq + 1);
      } else {
        const key = cur.slice(2);
        const next = argv[i + 1];
        if (next !== undefined && !next.startsWith("--")) {
          flags[key] = next;
          i++;
        } else {
          flags[key] = true;
        }
      }
    } else {
      positionals.push(cur);
    }
  }
  return { positionals, flags };
}

function strFlag(flags: Record<string, string | boolean>, key: string): string | undefined {
  const v = flags[key];
  return typeof v === "string" && v !== "" ? v : undefined;
}

function detectRepoSlug(cwd: string): string {
  if (process.env["GITHUB_REPOSITORY"]) return process.env["GITHUB_REPOSITORY"];
  try {
    const url = execFileSync("git", ["remote", "get-url", "origin"], { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
    const m = /github\.com[:/]([\w.-]+\/[\w.-]+?)(?:\.git)?$/i.exec(url);
    if (m?.[1]) return m[1];
  } catch {
    // ignore
  }
  throw new Error("Could not determine repository slug (pass --repo OWNER/NAME or set GITHUB_REPOSITORY).");
}

async function makeGitHubClient(repo: string): Promise<GitHub> {
  const appId = process.env["FACTORY_APP_ID"];
  const appKey = process.env["FACTORY_APP_PRIVATE_KEY"];
  if (appId && appKey) {
    const getToken = tokenSource(() =>
      mintInstallationToken(appId, appKey, repo, {
        contents: "write",
        issues: "write",
        pull_requests: "write",
        checks: "write",
        actions: "write",
      }),
    );
    return new GitHub({ repo, tokenFrom: getToken });
  }
  const token = process.env["GH_TOKEN"] ?? process.env["GITHUB_TOKEN"];
  return new GitHub({ repo, ...(token ? { token } : {}) });
}

function printHelp(): void {
  process.stdout.write(
    [
      `bsf ${VERSION} — Universal Software Factory Runner`,
      "",
      "Commands:",
      "  bsf connect [--detect] [--refresh] [--driver ID] [--provider ID] [--auth MODE] [--base-url URL]",
      "  bsf harness ensure|test",
      "  bsf chat --mode warm|turn|approve|apply-edit|drop [--chat-id ID] [--inbox-id ID] [--issue N] [--actor USER]",
      "  bsf work --work-item ID [--mode standard|tournament|pr-revision|setup-trial|sandbox-repair|resume]",
      "  bsf check-pr policy|clear|review|ci-failure [options]",
      "  bsf check-local [--prose]",
      "  bsf schedule [--job garden|harden|upgrade|sandbox|resume|all] [--cron \"TIME\"] [--default-branch NAME]",
      "  bsf sandbox checks|setup|prove|touched [--repo-path DIR] [--before SHA]",
      "  bsf guardrails sync|run-static|run-formal|run-prose [--repo-path DIR]",
      "  bsf baseline RULE... | --all [--lower] [--repo-path DIR]",
      "  bsf local-hook --install|--uninstall|--sync|--sent|--forget [--repo OWNER/NAME] [--allow-public] [--with-checks]",
      "  bsf learn-from-past [--repo OWNER/NAME] [--allow-public]",
      "  bsf send-to-factory --title TEXT --spec-file FILE|- [--context-file FILE] [--race] [--repo OWNER/NAME]",
      "  bsf schema-surface [--check|--freeze]",
      "  bsf doctor",
      "",
    ].join("\n"),
  );
}

/** Whether GitHub says the repository is public. Unknown (gh missing or offline) counts as private. */
function isPublicRepo(repo: string, cwd: string): boolean {
  try {
    return execFileSync("gh", ["repo", "view", repo, "--json", "isPrivate", "-q", ".isPrivate"], {
      cwd, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], timeout: 10_000,
    }).trim() === "false";
  } catch {
    return false;
  }
}

async function main(): Promise<number> {
  const { positionals, flags } = parseArgs(process.argv.slice(2));
  if (flags["version"] === true || positionals[0] === "--version") {
    const versionFile = join(dirname(fileURLToPath(import.meta.url)), "VERSION");
    const out = existsSync(versionFile) ? readFileSync(versionFile, "utf8").trim() : VERSION;
    process.stdout.write(`${out}\n`);
    return 0;
  }
  if (positionals.length === 0 || flags["help"] === true || positionals[0] === "help") {
    printHelp();
    return 0;
  }

  const cmd = positionals[0]!;
  const repoDir = strFlag(flags, "repo-path") ?? process.cwd();

  switch (cmd) {
    case "schema-surface": {
      const frozenPath = join(SCHEMA_DIR, SURFACE_FILE);
      const live = surfaceForDirectory(SCHEMA_DIR);
      if (flags["freeze"] === true) {
        const at = new Date().toISOString().slice(0, 10);
        writeFrozen(frozenPath, live, at, 2);
        process.stdout.write(`froze ${Object.keys(live).length} schema files at ${at}\n`);
        return 0;
      }
      if (!existsSync(frozenPath)) {
        process.stderr.write(`${frozenPath} does not exist; run bsf schema-surface --freeze\n`);
        return 1;
      }
      const frozen = readFrozen(frozenPath).surface;
      const drift = compareSurface(frozen, live);
      const breaking = uncoveredBreaking(frozen, live, drift);
      for (const d of breaking) process.stderr.write(`BREAKING  ${d.file}${d.pointer} ${d.what}\n`);
      if (breaking.length > 0) return 1;
      process.stdout.write("the schemas match the frozen shape\n");
      return 0;
    }

    case "check-local": {
      const res = await runCheckLocal({
        repoDir,
        includeProse: flags["prose"] === true,
      });
      process.stdout.write(`${res.summary}\n`);
      return res.ok ? 0 : 1;
    }

    case "guardrails": {
      const sub = positionals[1] ?? "sync";
      const list = loadGuardrails(repoDir);
      if (sub === "sync") {
        writeGuardrailsWithCopy(repoDir, list);
        process.stdout.write(`Synced ${list.guardrails.filter((g) => g.status === "active").length} active guardrails to .factory/guardrails/GUARDRAILS.md\n`);
        return 0;
      }
      const changed = (strFlag(flags, "files") ?? "").split(",").filter(Boolean);
      if (sub === "run-static") {
        const r = await runStaticGuardrails(repoDir, changed, list);
        for (const f of r.failures) process.stderr.write(`FAIL ${f.id}: ${f.detail}\n`);
        if (r.ok) process.stdout.write(r.ran > 0 ? `PASS guardrails:static (${r.ran})\n` : "SKIP guardrails:static (no static rules apply to these files)\n");
        return r.ok ? 0 : 1;
      }
      if (sub === "run-formal") {
        const r = await runFormalGuardrails(repoDir, changed, list);
        for (const f of r.failures) process.stderr.write(`FAIL ${f.id}: ${f.detail}\n`);
        return r.ok ? 0 : 1;
      }
      if (sub === "run-prose") {
        const cfg = loadFactoryConfig(repoDir);
        const harness = resolveHarness(cfg);
        if (!hasHarnessAuth(harness)) {
          throw new Error(`Missing auth for configured harness (${harness.label}). Set FACTORY_HARNESS_AUTH or run \`./.factory/bin/bsf connect\`.`);
        }
        const r = await runProseGuardrails({ repoDir, changedFiles: changed, list, harness, model: cfg.models.prose });
        for (const f of r.failures) process.stderr.write(`FAIL ${f.id}: ${f.detail}\n`);
        return r.ok ? 0 : 1;
      }
      throw new Error(`Unknown guardrails subcommand: ${sub}`);
    }

    case "baseline": {
      // Writes down the old violations a rule already has, so only new ones fail. `--lower` only ever takes things off.
      const list = loadGuardrails(repoDir);
      const lowerOnly = flags["lower"] === true;
      const named = positionals.slice(1);
      const counted = list.guardrails.filter((g) => g.kind === "static" && g.status === "active" && g.count_command !== undefined).map((g) => g.id);
      const ids = lowerOnly && named.length === 0 && flags["all"] !== true
        ? counted.filter((id) => loadBaselines(repoDir).rules[id] !== undefined)
        : flags["all"] === true ? counted : named;
      if (ids.length === 0) {
        process.stdout.write(lowerOnly ? "No rule has old violations on record, so nothing to lower.\n" : "Name a rule, or pass --all.\n");
        return lowerOnly ? 0 : 1;
      }
      const done = await recordBaseline(repoDir, list, ids, { lowerOnly });
      for (const d of done) {
        process.stdout.write(d.count === 0 ? `${d.id}: no old violations left, so the rule is strict.\n` : `${d.id}: ${d.count} old violation${d.count === 1 ? "" : "s"} in ${d.files} file${d.files === 1 ? "" : "s"} recorded. They may stay, but no new ones may be added.\n`);
      }
      return 0;
    }

    case "sandbox": {
      const sub = positionals[1] ?? "checks";
      if (sub === "plan") {
        // Written to a workflow step's output file: where the job runs, what it caches, how long it may take.
        process.stdout.write(planOutput(planSandbox(repoDir)));
        return 0;
      }
      if (sub === "touched") {
        // Did the pushed change touch the sandbox's recipe or a file its cache is built from?
        const touched = sandboxFilesTouched(repoDir, strFlag(flags, "before"));
        process.stdout.write(`${touched}\n`);
        return 0;
      }
      const recipe = loadSandboxRecipe(repoDir);
      const secrets = parseSandboxSecretsEnv(process.env["FACTORY_SANDBOX_ENV"]);
      const sup = new SandboxSupervisor(repoDir, recipe, secrets);
      if (sub === "setup") {
        await sup.runSetup();
        return 0;
      }
      if (sub === "checks") {
        const res = await sup.runChecks(repoDir);
        for (const r of res.results) {
          process.stdout.write(`${r.result.code === 0 ? "PASS" : "FAIL"} ${r.check.name}\n`);
        }
        return res.ok ? 0 : 1;
      }
      if (sub === "prove") {
        try {
          await sup.runSetup();
          await sup.startServices();
          const res = await sup.runChecks(repoDir);
          for (const r of res.results) {
            process.stdout.write(`${r.result.code === 0 ? "PASS" : "FAIL"} ${r.check.name}\n`);
          }
          if (!res.ok) return 1;
          await sup.startDaemons(repoDir);
          process.stdout.write(
            `Sandbox proof passed (${recipe.services.length} service(s), ${recipe.checks.length} check(s), ${recipe.daemons.length} daemon(s)).\n`,
          );
          return 0;
        } finally {
          await sup.stopAll();
        }
      }
      throw new Error(`Unknown sandbox subcommand: ${sub}`);
    }

    case "local-hook": {
      if (flags["sent"] === true) {
        process.stdout.write(`${renderSent(readSent())}\n`);
        return 0;
      }
      if (flags["forget"] === true) {
        const repo = strFlag(flags, "repo") ?? detectRepoSlug(repoDir);
        const removed = forgetSaid(saidPath(repo));
        process.stdout.write(removed ? `Deleted local cache for ${repo}.\n` : `No local cache found for ${repo}.\n`);
        return 0;
      }
      if (flags["uninstall"] === true) {
        process.stdout.write(`${uninstallLocalHook(repoDir)}\n`);
        return 0;
      }
      if (flags["install"] === true) {
        const repo = strFlag(flags, "repo") ?? detectRepoSlug(repoDir);
        const msg = installLocalHook({
          repo,
          repoPath: repoDir,
          isPublic: isPublicRepo(repo, repoDir),
          allowPublic: flags["allow-public"] === true,
          withChecks: flags["with-checks"] === true,
        });
        process.stdout.write(`${msg}\n`);
        return 0;
      }
      if (flags["sync"] === true) {
        const repo = strFlag(flags, "repo") ?? detectRepoSlug(repoDir);
        const targetPath = strFlag(flags, "repo-path") ?? repoDir;
        let store: FactoryStore | null = null;
        try {
          const gh = await makeGitHubClient(repo);
          store = new FactoryStore(gh);
        } catch {
          // Local gh token may be unavailable; onCapture will throw so records aren't silently marked sent.
        }
        const res = await syncMemexCorrections({
          repo,
          repoPath: targetPath,
          force: flags["force"] === true,
          onCapture: async (recs) => {
            if (!store) throw new Error("GitHub authentication unavailable for local-hook upload.");
            await uploadCorrection(store, recs);
          },
        });
        process.stdout.write(`memex-sync: scanned ${res.scannedSessions} session(s), captured ${res.captured}${res.skippedReason ? ` (${res.skippedReason})` : ""}\n`);
        return 0;
      }
      throw new Error("Pass one of --install, --uninstall, --sync, --sent, or --forget.");
    }

    case "learn-from-past": {
      // Setup asked first. Reads this checkout's past coding sessions once, records the
      // corrections (redacted) for the factory, and prints them so setup can make guardrails.
      const repo = strFlag(flags, "repo") ?? detectRepoSlug(repoDir);
      // Corrections are stored in the repository, so on a public one anyone could read them.
      if (isPublicRepo(repo, repoDir) && flags["allow-public"] !== true) {
        throw new Error(`${repo} is public, so anyone could read corrections recorded there. Pass --allow-public to do it anyway.`);
      }
      const store = new FactoryStore(await makeGitHubClient(repo));
      const res = await learnFromPastSessions({ repo, repoPath: repoDir, onCapture: async (recs) => { await uploadCorrection(store, recs); } });
      process.stdout.write(`Read ${res.scannedSessions} past session(s), found ${res.captured} new correction(s)${res.skippedReason ? ` (${res.skippedReason})` : ""}.\n\n`);
      const said = await store.data.readJson<{ records?: SharedCorrection[] }>("hooks/said.json");
      process.stdout.write(`${renderLocalCorrections(said?.records ?? [])}\n`);
      return 0;
    }

    case "send-to-factory": {
      // The person's local agent hands over a plan they approved. Same as Approve & Start on the dashboard.
      if (!existsSync(join(repoDir, ".factory", "definition", "factory.yaml"))) {
        throw new Error("No factory is set up in this folder, so there is nowhere to send the work.");
      }
      const title = strFlag(flags, "title");
      const specFile = strFlag(flags, "spec-file");
      if (!title || !specFile) throw new Error("Pass --title and --spec-file (use - to read the plan from standard input).");
      const readText = (file: string): string => readFileSync(file === "-" ? 0 : file, "utf8");
      const contextFile = strFlag(flags, "context-file");
      const repo = strFlag(flags, "repo") ?? detectRepoSlug(repoDir);
      const gh = await makeGitHubClient(repo);
      let actor = "owner";
      try {
        actor = execFileSync("gh", ["api", "user", "--jq", ".login"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim() || actor;
      } catch { /* the plan is still sent as the owner */ }
      const sent = await sendToFactory({
        gh, store: new FactoryStore(gh), title, specMarkdown: readText(specFile),
        ...(contextFile ? { context: readText(contextFile) } : {}),
        race: flags["race"] === true, actor,
      });
      process.stdout.write(
        sent.status === "already"
          ? `This is already in the factory, so nothing new was sent.\nWatch it here: ${sent.url}\n`
          : `Sent to the factory. It starts in about a minute.\nWatch it here: ${sent.url}\n`,
      );
      return 0;
    }

    case "chat": {
      const repo = strFlag(flags, "repo") ?? detectRepoSlug(repoDir);
      const gh = await makeGitHubClient(repo);
      await loadStoredPrices(new FactoryStore(gh));
      const mode = (strFlag(flags, "mode") ?? "warm") as "warm" | "turn" | "approve" | "apply-edit" | "drop";
      const issueStr = strFlag(flags, "issue");
      const chatId = strFlag(flags, "chat-id");
      const inboxId = strFlag(flags, "inbox-id");
      const issueEvent = strFlag(flags, "message") ? null : readIssueEvent(process.env, loadPolicyConfig(repoDir));
      if (issueEvent && "skip" in issueEvent) {
        process.stdout.write(`${issueEvent.skip}\n`);
        return 0;
      }
      const messageText = strFlag(flags, "message") ?? issueEvent?.message;
      const requestedPipeline = issueEvent && "message" in issueEvent ? issueEvent.pipeline : undefined;
      await runChiefOfStaff({
        gh,
        repoDir,
        mode,
        ...(chatId ? { chatId } : {}),
        ...(inboxId ? { inboxId } : {}),
        ...(issueStr ? { issueNumber: Number(issueStr) } : {}),
        actor: strFlag(flags, "actor") ?? process.env["GITHUB_ACTOR"] ?? "owner",
        ...(messageText ? { messageText } : {}),
        ...(requestedPipeline ? { requestedPipeline } : {}),
        ...(process.env["ANTHROPIC_API_KEY"] ? { anthropicApiKey: process.env["ANTHROPIC_API_KEY"] } : {}),
        actionsRunId: process.env["GITHUB_RUN_ID"] ? Number(process.env["GITHUB_RUN_ID"]) : null,
      });
      return 0;
    }

    case "work": {
      const repo = strFlag(flags, "repo") ?? detectRepoSlug(repoDir);
      const workItemId = strFlag(flags, "work-item");
      if (!workItemId) throw new Error("--work-item is required.");
      const gh = await makeGitHubClient(repo);
      const priceAge = await loadStoredPrices(new FactoryStore(gh));
      const staleNote = stalePriceNotice(priceAge);
      if (staleNote !== null) process.stdout.write(`${staleNote}\n`);
      if (flags["mark-aborted"] === true) {
        const reason = strFlag(flags, "reason") ?? "The workflow job stopped or timed out before finishing.";
        const updated = await markWorkItemAborted({ gh, workItemId, reason });
        process.stdout.write(updated ? `Marked ${workItemId} as aborted.\n` : `${workItemId} already finished.\n`);
        return 0;
      }
      const cfg = loadFactoryConfig(repoDir);
      const harness = resolveHarness(cfg);
      const appPrivateKey = process.env["FACTORY_APP_PRIVATE_KEY"];
      const githubToken = process.env["GITHUB_TOKEN"];
      const run = await runWorkSupervisor({
        gh,
        repoDir,
        workItemId,
        mode: (strFlag(flags, "mode") ?? "standard") as RunMode,
        ...(harness.authSecret ? { anthropicApiKey: harness.authSecret } : {}),
        ...(appPrivateKey ? { appPrivateKey } : {}),
        ...(githubToken ? { githubToken } : {}),
        actionsRunId: process.env["GITHUB_RUN_ID"] ? Number(process.env["GITHUB_RUN_ID"]) : null,
      });
      const costText = run.billing_mode === "subscription"
        ? `Included (~$${run.cost_usd.toFixed(2)} est.)`
        : run.billing_mode === "credits" ? "credits" : `$${run.cost_usd.toFixed(2)}`;
      process.stdout.write(`Run ${run.id}: ${run.outcome} (${costText}, ${run.duration_sec}s)\n`);
      return run.outcome === "passed" || wasHandedOff(run) ? 0 : 1;
    }

    case "connect": {
      const repo = strFlag(flags, "repo");
      const driver = strFlag(flags, "driver") as HarnessDriverId | undefined;
      const auth = strFlag(flags, "auth") as HarnessAuthMode | undefined;
      const provider = strFlag(flags, "provider");
      const baseUrl = strFlag(flags, "base-url");
      const apiKey = strFlag(flags, "api-key");
      await runConnectCommand({
        repoDir,
        ...(repo ? { repo } : {}),
        detectOnly: Boolean(flags["detect"]),
        refresh: Boolean(flags["refresh"]),
        ...(driver ? { driver } : {}),
        ...(auth ? { auth } : {}),
        ...(provider ? { provider } : {}),
        ...(baseUrl ? { baseUrl } : {}),
        ...(apiKey ? { apiKey } : {}),
        skipSecretUpload: Boolean(flags["skip-secret-upload"]),
        skipSmokeTest: Boolean(flags["skip-smoke-test"]),
        allowPublicSubscription: Boolean(flags["allow-public-subscription"]),
      });
      return 0;
    }

    case "harness": {
      const sub = positionals[1];
      if (sub === "ensure") {
        let cfg;
        try { cfg = loadFactoryConfig(repoDir); } catch { cfg = null; }
        const res = ensureHarnessCli(cfg);
        process.stdout.write(`${res.message}\n`);
        return 0;
      }
      if (sub === "test") {
        const res = await runHarnessSmokeTest(repoDir);
        process.stdout.write(`${res.message}\n`);
        return res.ok ? 0 : 1;
      }
      throw new Error(`Unknown harness subcommand: ${sub}`);
    }

    case "check-pr": {
      const sub = positionals[1];
      const repo = strFlag(flags, "repo") ?? detectRepoSlug(repoDir);
      const gh = await makeGitHubClient(repo);
      if (sub === "policy") {
        const pr = Number(strFlag(flags, "pr"));
        const pipeline = strFlag(flags, "pipeline") as Pipeline | undefined;
        const r = await runCheckPrPolicy({ gh, repoDir, prNumber: pr, ...(pipeline ? { pipeline } : {}) });
        for (const v of r.violations) process.stderr.write(`POLICY VIOLATION: ${v}\n`);
        return r.ok ? 0 : 1;
      }
      if (sub === "clear") {
        const pr = Number(strFlag(flags, "pr"));
        const sha = strFlag(flags, "sha") ?? "";
        const apiKey = process.env["ANTHROPIC_API_KEY"];
        const r = await runCheckPrClear({ gh, repoDir, prNumber: pr, headSha: sha, ...(apiKey ? { anthropicApiKey: apiKey } : {}) });
        process.stdout.write(`${r.summary}\n`);
        return r.ok ? 0 : 1;
      }
      if (sub === "review") {
        const pr = Number(strFlag(flags, "pr"));
        const r = await handlePrReviewRevision({
          gh,
          repoDir,
          prNumber: pr,
          reviewer: strFlag(flags, "reviewer") ?? "owner",
          association: strFlag(flags, "association") ?? "NONE",
          reviewBody: process.env["REVIEW_BODY"] ?? "",
          defaultBranch: strFlag(flags, "default-branch") ?? "main",
        });
        process.stdout.write(`${r.reason}\n`);
        return 0;
      }
      if (sub === "ci-failure") {
        const r = await handleMainlineCiFailure({
          gh,
          repoDir,
          suiteName: strFlag(flags, "suite") ?? "CI",
          ...(strFlag(flags, "suite-id") !== undefined ? { suiteId: Number(strFlag(flags, "suite-id")) } : {}),
          headSha: strFlag(flags, "sha") ?? "",
          defaultBranch: strFlag(flags, "default-branch") ?? "main",
        });
        process.stdout.write(r.created ? `Created repair item ${r.workItemId}\n` : "Skipped.\n");
        return 0;
      }
      if (sub === "on-push") {
        const r = await handleMainlinePush({
          gh,
          repoDir,
          defaultBranch: strFlag(flags, "default-branch") ?? "main",
        });
        process.stdout.write(`on-push: synced ${r.syncedMerged.length} merged PR(s), dispatched ${r.conflictDispatched.length} conflict fix(es).\n`);
        return 0;
      }
      throw new Error(`Unknown check-pr subcommand: ${sub}`);
    }

    case "schedule": {
      const repo = strFlag(flags, "repo") ?? detectRepoSlug(repoDir);
      const gh = await makeGitHubClient(repo);
      const cron = strFlag(flags, "cron") ?? "";
      // A named job wins. Otherwise the time that woke the workflow says which one, and a manual run does all three.
      let job = strFlag(flags, "job") ?? "";
      if (job === "" && cron !== "") {
        const found = jobForCron(repoDir, cron);
        if (found === null) {
          process.stdout.write(`schedule: nothing to do for the time "${cron}", it is not one of the times in factory-schedule.yml\n`);
          return 0;
        }
        job = found;
      }
      if (job === "") job = "all";
      const defaultBranch = strFlag(flags, "default-branch") ?? "main";
      const jobs: readonly ScheduleJob[] =
        job === "all" ? ["garden", "harden", "upgrade", "resume"] : [job as ScheduleJob];
      for (const j of jobs) {
        const r = await runScheduleJob({ gh, repoDir, job: j, defaultBranch });
        process.stdout.write(`${j}: ${r.status}\n`);
      }
      return 0;
    }

    case "preview-pr": {
      const base = strFlag(flags, "base") ?? "main";
      const title = strFlag(flags, "title") ?? "Preview PR";
      const pipeline = (strFlag(flags, "pipeline") ?? "product_work") as "product_work" | "hardening" | "gardening" | "definition" | "conflict";
      const specPath = strFlag(flags, "spec");
      const noLlm = Boolean(flags["no-llm"]);
      const specMarkdown = specPath && existsSync(specPath) ? readFileSync(specPath, "utf8") : title;
      const diffShort = execFileSync("git", ["diff", "--shortstat", `${base}..HEAD`], { cwd: repoDir, encoding: "utf8" }).trim();
      const diffStatText = execFileSync("git", ["diff", "--stat", `${base}..HEAD`], { cwd: repoDir, encoding: "utf8" }).trim();
      const diffExcerpt = execFileSync("git", ["diff", `${base}..HEAD`], { cwd: repoDir, encoding: "utf8", maxBuffer: 16 * 1024 * 1024 }).trim();
      const filesMatch = /(\d+)\s+files?\s+changed/.exec(diffShort);
      const insMatch = /(\d+)\s+insertions?\(\+\)/.exec(diffShort);
      const delMatch = /(\d+)\s+deletions?\(-\)/.exec(diffShort);
      const diffStat = filesMatch
        ? { filesChanged: Number(filesMatch[1] ?? 0), insertions: Number(insMatch?.[1] ?? 0), deletions: Number(delMatch?.[1] ?? 0), summaryLine: diffShort }
        : null;
      const gates = { static: "pass", formal: "skip", prose: "skip", verifier: "pass" } as const;
      const attempts = [{
        attempt: 1,
        builder_report: diffStatText || "Local diff preview.",
        builder_complete: true,
        gates,
        verifier_verdict: "pass" as const,
        verifier_breakdown: "Local preview run.",
        media: [],
        trajectories: {},
        cost_usd: 0,
        duration_sec: 1,
      }];
      let repo = "owner/repo";
      try { repo = detectRepoSlug(repoDir); } catch { /* local-only fallback */ }
      let model = "sonnet";
      let harness = resolveHarness(null);
      try {
        const cfg = loadFactoryConfig(repoDir);
        model = cfg.models.chief_of_staff;
        harness = resolveHarness(cfg);
      } catch { /* default model */ }
      const presenter = !noLlm && hasHarnessAuth(harness)
        ? await runPrPresenter({
          repoDir, repo, runId: "run_preview", title, pipeline, mode: "standard", outcome: "passed",
          updatingExistingPr: false, specMarkdown, diffStatText, diffStat, diffExcerpt, gates, attempts,
          artifacts: [], harness, model,
        })
        : null;
      const rendered = renderPrBody({
        repo, runId: "run_preview", pipeline, outcome: "passed", gates, attempts,
        durationSec: 60, costUsd: 0, diffStat, presenterMarkdown: presenter?.markdown ?? null,
      });
      process.stdout.write(`${rendered}\n`);
      return 0;
    }

    case "prices": {
      const sub = positionals[1] ?? "status";
      const repo = strFlag(flags, "repo") ?? detectRepoSlug(repoDir);
      const store = new FactoryStore(await makeGitHubClient(repo));
      if (sub === "refresh") {
        const r = await refreshPrices({ store });
        process.stdout.write(`${r.status}\n`);
        return 0;
      }
      const f = await loadStoredPrices(store);
      process.stdout.write(`The price list was read ${f.age_days} day(s) ago (${f.as_of.slice(0, 10)}, from ${f.from === "refresh" ? "this factory's own daily refresh" : "the copy shipped with the factory"}).${f.stale ? " It is out of date." : ""}\n`);
      return 0;
    }

    case "doctor": {
      const cfg = loadFactoryConfig(repoDir);
      loadSandboxRecipe(repoDir);
      loadGuardrails(repoDir);
      const harness = resolveHarness(cfg);
      if (flags["verify-remote"] === true) {
        const repo = strFlag(flags, "repo") ?? detectRepoSlug(repoDir);
        const varsOut = execFileSync("gh", ["variable", "list", "-R", repo], { cwd: repoDir, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], timeout: 15_000 });
        const secretsOut = execFileSync("gh", ["secret", "list", "-R", repo], { cwd: repoDir, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], timeout: 15_000 });
        const missing: string[] = [];
        if (!/^FACTORY_APP_ID\b/m.test(varsOut)) missing.push("variable FACTORY_APP_ID");
        if (!/^FACTORY_APP_PRIVATE_KEY\b/m.test(secretsOut)) missing.push("secret FACTORY_APP_PRIVATE_KEY");
        if (harness.auth === "subscription" || harness.auth === "api_key") {
          const hasHarnessSecret = /^FACTORY_HARNESS_AUTH\b/m.test(secretsOut)
            || (harness.driver === "claude-code" && /^ANTHROPIC_API_KEY\b/m.test(secretsOut));
          if (!hasHarnessSecret) missing.push(`secret FACTORY_HARNESS_AUTH (required for ${harness.label})`);
        }
        if (missing.length > 0) {
          throw new Error(`Factory is NOT ready — missing on GitHub (${repo}): ${missing.join(", ")}. Complete setup before opening the PR.`);
        }
      }
      process.stdout.write(`Factory configuration, sandbox/2 recipe, and guardrails/2 are valid (harness: ${harness.label}).\n`);
      return 0;
    }

    default:
      process.stderr.write(`Unknown command: ${cmd}\n`);
      printHelp();
      return 1;
  }
}

void main()
  .then((code) => {
    process.exit(code);
  })
  .catch((err: unknown) => {
    process.stderr.write(`${err instanceof Error ? err.message : String(err)}\n`);
    process.exit(1);
  });
