#!/usr/bin/env node
import { execFileSync } from "node:child_process";
import { branchPoint } from "./lib/branch-point.js";
import { runSettings } from "./commands/settings-run.js";
import * as settingsLib from "./lib/settings.js";
import { dashboardLink } from "./lib/dashboard-link.js";
import { GitHub, rateLimited } from "./lib/github.js";
import { GUARDRAILS_PATH, listFromText, loadGuardrails } from "./lib/guardrails.js";
import {
  DiskLoader, RefLoader, loadPolicy, loadBaselines, loadCoverage, changedFilesSince, changedLinesSince,
  POLICY_PATH, resolveRead,
} from "./lib/config.js";
import { gateFailureTail, runStaticGate, runCoverageGate, repoHasTests, checkedFromCheckRuns, summarizeGates, GATES_CHECK, type JobResult } from "./commands/gates-run.js";
import { runPolicyCommand } from "./commands/policy-run.js";
import { isSetupChange, planGates, queuedPullNumber } from "./commands/gates.js";
import { SCHEMA_NAMES, SCHEMA_MAJOR, assertValid, type SchemaName, SCHEMA_DIR } from "./lib/schema.js";
import { runIntakeCommand, recordIntakeCommand } from "./commands/intake-run.js";
import { runRollupCommand, squashMedia } from "./commands/rollup-run.js";
import { runMergeCommand } from "./commands/merge-run.js";
import { runConflictsCommand } from "./commands/conflicts.js";
import { runSyncCommand } from "./commands/sync-settings.js";
import { auditOutcome, auditVerdict, mergedPrsForHead, runAuditCommand } from "./commands/audit.js";
import { scanAssetHosts } from "./commands/asset-hosts.js";
import {
  scanProse, renderProse, budgetVerdict, budgetBytes, alwaysLoaded, proseBaseSizes, prosePayload,
} from "./commands/repo-prose.js";
import { planUninstall, applyUninstall, formatPlan, removeLocalFactory, removeLocalFactoryBranches, removeFactoryWorktrees, LOCAL_FACTORY_DIR } from "./commands/uninstall.js";
import { readBrainstorm, render as renderBrainstorm } from "./commands/brainstorm.js";
import { byFileOf } from "./commands/gates.js";
import { parseYaml } from "./lib/yaml.js";
import type { Policy } from "./lib/types.js";
import { runDoctor, formatReport } from "./commands/doctor.js";
import { findDashboard, serveDashboard } from "./commands/serve.js";
import {
  submitContribution,
  type Contribution,
} from "./commands/contribute.js";
import {
  surfaceForDirectory,
  compareSurface,
  uncoveredBreaking,
  freezeRefusal,
  readFrozen,
  writeFrozen,
} from "./commands/schema-freeze.js";
import { runReviewDue, runReviewRoute, type ScoredFailure } from "./commands/review.js";
import { planRun, afterGates } from "./commands/run-plan.js";
import { buildStepReport, writeStepReport, changedFilesFromGit, type Harness } from "./commands/step-report.js";
import { pausedPipelines, type BudgetState } from "./commands/rollup.js";
import {
  BUDGET_PATH, rollMonth, used, creditsToUsd,
  measuredTokens, detectionUsd, DETECTION, canStart, type BudgetDoc, type BudgetLimits, type BudgetMeasure,
} from "./commands/budget.js";
import { loadFactory, trustedRoot } from "./lib/config.js";
import { limit } from "./lib/limits.js";
import { modelFor, modelOrStandIn, STAND_INS } from "./lib/models.js";
import { reportApiCalls } from "./lib/apicalls.js";
import { startSandbox, loadManifest, loadManifestAt, trialSandbox, freezeManifest, needsHost, servesOnHost, serveOnHost, closedEnv, trialMet } from "./commands/sandbox.js";
import { fetchWorkItem, writeSpec, fetchArtifact, storeMedia } from "./commands/role-io.js";
import { hardenContext, reviewCollect, reviewWrite } from "./commands/role-steps.js";
import { runTestsGate, bothWays, testChain, pickWays, type TestsGateResult } from "./commands/tests-gate.js";
import { readCoverage } from "./lib/tools.js";
import { mineCorrections, listSessions, clusterCorrections, proposalsFrom } from "./commands/mine.js";
import { mineRepo } from "./commands/mine-repo.js";
import { mineGithub, ghAt, filesInCommit, repoSlug } from "./commands/mine-github.js";
import { assembleMine, splitFindings } from "./commands/mine-classify.js";
import { assessCheck, writeSurvey } from "./commands/assess-check.js";
import { runScorers, loadRubrics } from "./commands/score.js";
import { readFileSync, appendFileSync, writeFileSync, mkdirSync, existsSync, readdirSync, statSync, rmSync } from "node:fs";
import type { SpecGateInput, SpecLike } from "./commands/spec-gate.js";
import { dirname, join } from "node:path";
import { unmetNeeds } from "./lib/command-needs.js";
import { factoryBroke, ifBroken, readOrSay } from "./lib/factory-fault.js";
import { fileURLToPath } from "node:url";

/**
 * `bsf` — the factory's deterministic runner.
 *
 * Every factory workflow is a thin wrapper around one of these commands. The
 * agents are the only part that isn't deterministic; routing, policy, gates,
 * the queue and the rollups all live here so they behave the same every time
 * and can be tested without a model.
 */

const VERSION = "1.0.0";

const USAGE = `bsf ${VERSION} — Build Software Factory runner

  bsf policy --pr N [--report-check NAME]
      Run the factory/policy check on a pull request. Reads the changed-file
      list, reviews and labels; never checks out the PR's code. policy.yaml
      comes from the default branch.

  bsf gates plan [--commit SHA] [--actor agent|human]
      Decide which gates to run for a commit, and say why.

  bsf gates static [--base REF] [--report-check NAME]
      Gate 1. Runs the repo's own linters, compares every rule's count per
      file against the baselines on the base ref, checks for weakening, and
      checks that the guardrail list and the checkers' own rules agree.

  bsf gates formal [--base REF] [--report-check NAME]
      Gate 1's proofs. Runs the formal guardrails whose covered code or own
      folder this change touches, each inside its time limit; reports nothing
      checked when none apply.

  bsf gates coverage [--base REF] [--pr N] [--report-check NAME]
      Gate 2's coverage half. Diff coverage of the changed files is the main
      check; total coverage must stay above the floor.

  bsf gates tests [--report-check NAME]
      Gate 2's test half. Reads the repo's own test check for this commit when
      it has one; runs the tests itself if that check does not report in time.

  bsf gates record --plan-static B --plan-formal B --plan-verification B --plan-agent B --static R --formal R --verification R --agent R [--commit SHA] [--work-item ID] [--pr N]
      Report factory/gates: the verdict over every gate the plan called for.
      Record a gate's result against the head commit, so the same commit is
      never checked twice.

  bsf gates reverify --pr N --sha SHA
      Run the failed jobs of a commit's gates again, once the run that asked for
      it has ended: for a failure that was not the change's fault (a crashed
      agent, a lost runner).

  bsf run resume WORK_ITEM [--attempt N] [--reason R]
      factory-run's answer to a re-dispatched attempt that finds its branch
      already pushed: pick the work up from the existing PR instead of starting over.

  bsf intake [--record-only] [--at TIME] [--event-name NAME] [--event PATH] [--plan]
      Normalize every unprocessed event into work items and dispatch runs.
      Appends the incoming event to the data ref before deciding anything, so
      a dropped run costs a delay rather than a request.

  bsf run plan WORK_ITEM [--attempt N] [--revision] | --pipeline P
      Which roles run for this attempt, and why. factory-run reads this.

  bsf run start WORK_ITEM [--attempt N] [--escalate true] [--first-step ROLE]
  bsf run after-gates WORK_ITEM --run-id R [--attempt N] [--pr N] [--build-result R] [--wait-min M] [--steps-dir DIR]
  bsf run after-gates --static S --verification V [--attempt N]
      What happens after the gates: verify, retry, escalate or clear. With
      --wait-min 0 (the default) a run whose gates have not reported parks its
      item in review and returns awaiting_gates.
  bsf run decide PR
      Finish the run parked on PR's gates: factory-gates calls this once the
      verdict is recorded. Nothing parked is a no-op.

  bsf rollup [--squash-media] [--plan]
      Rebuild index.json and ledger.json from the run files, and dispatch
      queued work when slots are free.

  bsf budget check [--pipeline P]
      Which pipelines are over their share of either monthly limit. With
      --pipeline, paused=true|false for that one (and true before setup).

  bsf budget reserve --key K --pipeline P --role R --model M --cap CREDITS
      [--detection-model M --detection-cap CREDITS]
      Before an agent step: hold the most it can cost (its credit cap plus one
      request past it, for the agent and its threat detection), or refuse and
      exit 1 if spent + held + this would pass the budget or the share.

  bsf budget measure --key K [--pipeline P] --model M --detection-artifact NAME [--agent-outcome O] --out PATH
      After the agent: write what it spent (the larger of its session's cost
      and its tokens at list price) for the settle step.

  bsf budget settle --key K [--measured PATH] [--detection-dir DIR]
      Replace a step's hold with its measured cost; anything unmeasured is
      charged its allowance.

  bsf budget status
  bsf budget verify   (budget.json and steps/ must agree to the cent)
  bsf budget minutes   (Actions minutes billed this month against the limit)
      Spent, held and left this month.

  bsf merge-queue [--apply]
  bsf quota wait
      Work the queue: update the head PR from main, or merge it.

  bsf garden plan --out PATH
  bsf garden check --plan PATH --out PATH
  bsf garden [--plan] [--checked PATH]
      The nightly run, in order: say which formal checks are due; run the static tools and those checks (no secrets);
      read the written rules, file the cleanup every kind needs and dispatch it.
  bsf garden runtime-result [--plan]
      Read what the audit's verifier run said about each runtime check, record the parts that hold, file the ones that do not.
  bsf garden record-audit [--commit SHA]
      Record that everything was checked at this commit against the current guardrail list (setup's last step).

  bsf conflicts scan [--no-dispatch]
  bsf report store --role R --dir DIR --work-item WI [--attempt N] [--commit SHA] [--context DIR]
  bsf report brief-context --work-item WI --pr N --out DIR
  bsf report shortfall --work-item WI --attempt N
      Whether the briefing attempt N stored falls short and should be written
      again (up to 3 retries), with the check's list for the next attempt, as
      the step outputs short and feedback.
  bsf report guide
      Print the standard technical.md and conceptual.md are written to: for a
      reader new to the codebase, from the ground up, in short plain sentences.
  bsf report breakdown-check --dir DIR [--base REF]
      Check the breakdowns a report.json in DIR names against that standard:
      sections and their order, length, every changed file (from git, against
      REF or the default branch), and sentence length. Exits 1 on a shortfall.
  bsf report brief-check --dir DIR --context DIR
  bsf report publish --work-item WI --pr N
  bsf report setup --dir D --trial-dir T --tier X --out BODY [--extra FILE]
  bsf report check --pr N --problems FILE
  bsf conflicts context WORK_ITEM --out DIR
  bsf conflicts button --pr N
      Find open factory PRs that became conflicting; dispatch resolution runs.

  bsf review due [--force true]
      Whether the scheduled review should run, and why.

  bsf review route --failures PATH [--plan]
      Group scored failures into problems and file each where its fix belongs.

  bsf sync-settings [--branch NAME] [--apply]
      Apply branch protection from factory.yaml. Adds checks, never removes.

  bsf attribution
      The credit line, as Markdown, from the one place it is defined.
  bsf audit [--commit SHA]
      After a push to main: did anything reach main without passing the gates,
      and is every compiled role workflow current with its source?
  bsf scan-asset-hosts [--root DIR] [--why]
      The external hosts this repo's own pages load. Each needs a sandbox stub.
  bsf repo-prose [--root DIR] [--out PATH] [--json]
      The conventions this repository writes down for agents — AGENTS.md,
      CLAUDE.md, CONTRIBUTING.md, .claude/skills/ and anything policy.yaml
      names. Every role reads these: they are the owners' own statement of
      house style, and the factory's context supplements them.
  bsf prose-budget [--root DIR]
      Did this change grow an always-loaded prose file past its budget?
      A file that was already over the cap, and that this change did not
      grow, passes. Past the cap, a new practice replaces one already there.
  bsf uninstall [--apply] [--purge-data] [--root DIR]
      Take the factory out of operation. Keeps everything it built.
      --apply also deletes the .factory/ folder on this computer, including
      files that were never committed.
  bsf brainstorm WORK_ITEM [--out PATH]
      The conversation held with the author, and what they agreed to, for a
      role to read.
  bsf talk run --issue N
      Hold the conversation about a request: stream replies onto the issue,
      wait for answers, and start the build when the person agrees to the
      summary. factory-talk runs this.
  bsf live start --role R [--work-item WI] [--cap-credits N] [--attempt N] [--pr N]
  bsf live serve --role R [--work-item WI] [--cap-credits N] [--attempt N] [--pr N]
  bsf live stop [--outcome success|neutral]
      The live reporter beside a role's agent: what it is doing and what it
      has spent, on the factory/live check run and the request's status
      comment, while it works. stop concludes the check and writes the step
      summary. Never fails the job.
  bsf watch ISSUE|wi_...|RUN_ID [--repo owner/name] [--once]
      Follow a request in the terminal: the conversation, each run's feed and
      spend, until its pull request is ready.

  bsf local-hook [--agent NAME] [--repo OWNER/NAME] [--repo-path PATH]
      The correction hook for a local agent session. Reads the message from
      stdin as the agent gives it, and when it is a correction hands it to
      the factory, which turns it into hardening work. Every message is also
      saved, exactly as typed, to a private file on this computer (never sent
      anywhere); mining reads that file. Prints nothing (Cursor gets
      {"continue":true}, Gemini CLI gets {}), never fails and never waits for
      the network, because a hook's output can reach the agent and the agent
      waits for its hook. NAME is claude-code, cursor, pi, kilo-code,
      hermes-agent, codex or gemini-cli.
  bsf local-hook --detect [--repo-path PATH]
      Which of those agents are on this computer: one line each, the NAME, a\n      tab, then how to say it aloud.
  bsf local-hook --install [--agent NAME] [--repo OWNER/NAME] [--repo-path PATH] [--allow-public]
  bsf local-hook --uninstall [--agent NAME] [--repo-path PATH]
      Turn the hook on or off for this checkout: for every agent found on this
      computer, or for the one named. It lives in each agent's own personal
      settings (yours alone, not the team's), and only for this folder. A
      public repository is refused unless --allow-public, because what you
      correct is then visible there.
  bsf local-hook --forget --repo OWNER/NAME
      Delete the private copy of your messages this computer saved for that
      repository.
  bsf local-hook --sent
      What this machine has sent, with when and to which repository. Kept in
      your own cache, never anywhere else.

  bsf agent-block write --text FILE [--root DIR] [--create FILE] [--dry-run]
      Put the factory's short note in every file your coding agent reads at the
      start of a session (AGENTS.md, CLAUDE.md and the like), or create it in
      one when there are none. Run again, it replaces the note and nothing else.
  bsf media ensure-ffmpeg --dir DIR
      Make sure the encoder the recordings need is installed, when DIR holds one.
  bsf retry <n> [--why TEXT] [--repo owner/name]
      Say what a retry will do, then post /retry on the issue or PR through the
      API (safe from Git Bash's path rewriting).
  bsf request --title TEXT [--body TEXT] [--kind feature|bug|tidy|harden] [--repo owner/name]
      File a request with the factory from your own computer. It opens an
      issue, where the factory asks its questions and you answer them, and
      says how to follow the request.
  bsf dispatch <n> [--repo owner/name]
      Start a queued request now, without waiting for the factory to pick it up.
  bsf comment <n> (--body TEXT | --body-file FILE) [--repo owner/name]
      Post a comment through the API, exactly as given.
  bsf browser serve [--port N]
      Run the browser on the runner, outside the agent's firewall, and point
      the agent's playwright-cli at it (factory.yaml sandbox.open_network).
  bsf schema-surface [--check] [--freeze [--new-major N]]
      Compare the schemas against the frozen shape in schema/SURFACE.json.
      An additive change is reported and allowed; a change that would stop
      already-written data validating fails, because that needs a new major
      release of the factory.

  bsf step-report --role R --out PATH [--usage PATH] [--session-dir PATH]
      Write one role's step report. Reads gh-aw's own session evidence first,
      then the harness's log, then the price table — and says the cost is
      unknown rather than estimating one the budget would then pause on.

  bsf fetch-work-item ID --out PATH [--spec-only] [--with-triage] [--with-shortlist]
      Write what a role may see into a file. Untrusted text is stripped here,
      not in the prompt.

  bsf write-spec ID --from PATH [--pipeline P]
  bsf fetch-gate-failures WORK_ITEM --out PATH [--files-dir DIR]
      With --files-dir, the capture files the acceptance judge looked at are copied there too.
  bsf acceptance --work-item W --commit C [--attempt N] [--pr N]
      The acceptance judge, run by code: would the person who asked accept what
      the change made? Looks at the captures of each surface the change touched
      and stores its answer with the work item's reports.
  bsf write-triage WORK_ITEM --from PATH
  bsf guardrails check
      The guardrail list and the tools' own configs agree, every entry is sound, and GUARDRAILS.md is current.
  bsf guardrails prove [--id ID]
      Each guardrail does what it says: static fails its bad example and passes its good one; a formal check passes
      and fails on its seeded violation inside its time limit; a prose rule's examples show it.
  bsf guardrails summary
      Count the work of making the code comply: guardrails per kind, formal
      time limits, files each prose rule covers, runtime answers owed. JSON.
  bsf guardrails brief [--role R] [--work-item FILE] [--files F] [--surfaces S]
      Writes GUARDRAILS.md; with --role it writes only the briefing an agent reads before it works.
  bsf guardrails decide --id ID --accept | --reject
      Answer a proposed guardrail. Accepting turns it on when it is complete enough to hold
      the code to (otherwise it says what is missing and exits 2, and hardening builds it
      first). Rejecting removes it and remembers the answer so it is not proposed again.
  bsf guardrails record [--out PATH]
  bsf run status WORK_ITEM [--ran STEP]
  bsf run fail-step WORK_ITEM --step triage
  bsf run record-incomplete --step ROLE [--from FILE]
  bsf run announce WORK_ITEM
      Make sure a run that produced no PR still told the author why.
  bsf run closed --pr N --merged true|false
  bsf run drop --items ID[,ID...] --why TEXT [--close-issue]
      Take work back. The request's issue stays open (the factory comments on
      it, labelled as from the factory) unless --close-issue is given.
  bsf spec check --file PATH [--pipeline P]
  bsf sandbox report --from PATH [--work-item ID]
      Store the spec role's plan and acceptance checks on the work item.

  bsf fetch-artifact NAME --out PATH [--run-id N]
      Read one of this run's artifacts, which is how role results travel.

  bsf store-media --run-dir DIR [--run-id ID]
      Put the verifier's screenshots and clips on the media ref.

  bsf harden-context ID --out PATH
      The existing guardrails, the proposals waiting for a person and the open work the hardener must check.

  bsf review-collect --out PATH
      The runs to grade since the last review, for the scorer.

  bsf review-write --scores PATH [--plan]
      Group the scorer's failures into problems and file each one.

  bsf mine-corrections --list [--repo-path PATH]
      List the sessions that would be read — date, harness, opening line — and
      read none of them. Phase 1 shows this to the user first, because these
      are their private conversations.

  bsf mine-corrections [--exclude ID,ID] [--out PATH] [--source NAME] [--classes PATH]
      Read the Claude Code and Cursor sessions the user did not exclude and
      find the moments they corrected an agent. Each one is a rule they
      already wanted. Installs the pinned memex when it is missing. Writes
      proposed guardrails. A checkout with no transcripts for those two
      tools is reported by the folders that were searched.
      Proposals are only ever added to .factory/guardrails/guardrails.yaml: what is
      already there stays, and one the user already rejected is not offered again.
      A fix subject, an applied review comment, and a bug issue closed by a
      commit are evidence. They become proposals only after a label says
      they are a rule and quotes their text. --classes is that label file.
      Exit 2 means findings are still unlabelled and setup is not finished.

  bsf assess write --from FILE [--root DIR]
      Write assessment.md from a filled-in survey JSON. The program owns the
      markdown; the writer fills in JSON.
  bsf assess check [--root DIR]
      Refuse a thin survey. assessment.md must cover the build, the test
      check, the patterns, a count where two patterns compete, coverage, and
      the miner's own summary sentence. The miner must have run, and every
      finding must be labelled.
  bsf assess fundamentals [--root DIR]
      Refuse a fundamentals.md that copies the README or AGENTS.md.

  bsf recompile-prepare
      Apply the frozen sandbox's research hosts to the spec role's network, ready for gh aw compile.
  bsf surfaces discover [--guidance]   (hints from library names and manifests, for the picture agent; not the picture)
  bsf picture due [--force true]   (is a rebuild of the picture of the repo due?)
  bsf picture collect --out DIR [--since COMMIT]   (what the picture agent reads)
  bsf picture write --dir DIR   (check the agent's draft and store the picture on the data ref)
  bsf guardrail-finder collect --out DIR
      What the guardrail finder reads beside the picture: the guardrail list and the last changes.
  bsf guardrail-finder file --from PATH [--plan]
      File the finder's proposals as ONE hardening request. Files nothing while an earlier one is open.
  bsf picture show [--part NAME] [--guidance]   (the picture every pipeline reads, with its date)
  bsf picture snapshot --out DIR   (a read-only copy of the picture for an agent, whose sandbox has no token)
  bsf evidence add --role R --kind K --file REL --observed O --line "..." [--check T] [--route R] [--viewport WxH]
      Record one artifact you kept (screenshot, recording, capture, query_result, log, report) in your
      evidence manifest: what check it addresses, whether it holds, and one factual line.
  bsf look FILE [--role R] [--dir DIR]
      Make a copy of a picture with a code in a bar below it, and print what was measured (size, flat
      colour, empty bottom, flat edge strips). Open the copy, read the code, and pass it to
      bsf evidence add with --seen CODE. Without it, a picture is recorded as not viewed.
  bsf sheet VIDEO [--at 3s,9s | --every 2s | --grid 4x3] [--crop WxH+X+Y]   |   bsf sheet IMG1 IMG2 ... [--label a,b]
      One picture of many frames (a video, across its whole length) or many pictures side by side,
      with the same code bar. Same --seen rule.
  bsf check --role R [--root DIR] [--hook]
      Check every file role R has written against its shape and rules, before it finishes. Prints each
      problem in plain words with the shape expected; exit 1 if any. --hook answers a Claude Code Stop
      hook: it sends the agent back to fix its files, at most five times in one session.
  bsf practice add TEXT
      Declare a practice every agent follows from now on. Opens a PR adding it to
      the guardrail list (as a static rule where code can check it, otherwise as a
      written rule). Same as commenting /practice TEXT on any issue or PR.
  bsf sandbox ui-paths [--file PATH]   (record which files are the UI)
  bsf enforcement detect [--file PATH] (record whether this repo can require checks)
  bsf sandbox secrets [--file PATH]  (refuse a recipe that pastes a password)
  bsf env scan [--root DIR] [--hold WORKFLOW] [--inputs JSON] [--names-file PATH] [--gate]
  bsf env list [--root DIR] [--names-file PATH]
  bsf env apply [--root DIR]
  bsf env resume [--root DIR]
  bsf env skipped [--root DIR]
  bsf credentials check [--need app,model]
  bsf upgrade plan
      Is a newer factory release out than the one installed? Sets the step outputs newer, tag, sha and source.
  bsf upgrade apply --release DIR --body-file FILE [--dry-run]
      Write the new release's files that the App may write (the runner, the agents' prompts, the settings) into this
      checkout. It reads DIR as data, runs none of it, never touches .github/workflows/, and writes the pull request's text to FILE.
  bsf upgrade pr --body-file FILE | --close
      Open or update the one upgrade pull request on factory/upgrade and ask GitHub to merge it once it is approved and
      its checks pass. --close closes it when nothing is left to upgrade.
  bsf upgrade merge --assets DIR [--dry-run]
      Move this checkout's settings to a release's defaults: a setting that is still an old default follows the new one,
      a setting you chose stays. The setup skill's installer calls it on an update.
  bsf journeys look
  bsf guardrails require-zero [--file PATH]
  bsf setup ready --trusted DIR
  bsf setup start [--amend TEXT]
  bsf setup plan --step journeys|recipe [--amend TEXT]
  bsf setup submit --dir DIR
  bsf setup finish --step journeys|recipe --from DIR [--amend TEXT] [--writer RESULT]
  bsf setup boot
  bsf setup pr
  bsf setup status [--repo OWNER/NAME] [--json]
  bsf sandbox dry-run   (start the sandbox and serve the app, as the checker will)
  bsf sandbox start [--serve] [--always-host] [--app-may-be-down] [--info-file PATH]
      Bring up the frozen sandbox: its services, its closed environment, its install.
  bsf sandbox restart [--set KEY=VALUE]... [--local]
      Start the app again with extra settings, for one check. Values are never printed or recorded.
  bsf sandbox run test|build|coverage|check NAME
      Run one of the sandbox's own commands on the runner, where the network is open, and print what it printed with secrets replaced. It never runs a command you type.
  bsf sandbox walkthrough-check --file PATH --dir DIR [--requests PATH] [--firewall PATH] [--draft] [--template]
      Judge the Stage 2 walkthrough from what was recorded: the app's responses
      and the firewall's refusals, checked against the report. --draft runs the
      same check inside the agent's container; --template writes a report
      skeleton with every journey named.
  bsf sandbox app-log --out FILE [--lines N]
      Write the end of the app's log on the runner to FILE, with every secret
      value the sandbox started with replaced by [redacted].
  bsf sandbox egress --logs DIR [--out PATH]
      The hosts the firewall refused, with counts and wildcard suggestions.
  bsf sandbox browser session --open PATH --wait-url GLOB [--script FILE] [--timeout S]
      Sign in with a real browser and print the cookies in the sign-in format.
  bsf sandbox report --trial PATH
      A trial's summary and the table of where its time went.
  bsf sandbox check [--file PATH]
      Validate a sandbox manifest.
  bsf sandbox trial --candidate PATH --out PATH [--until STAGE]
      Run a candidate manifest: the tier it actually reaches, its sign-in, and each dependency's probe.
  bsf sandbox freeze --rounds CANDIDATE:TRIAL[,...] --out PATH
      Write the manifest from the best measured round, at the tier it reached, with what it proved.
  bsf sandbox land --pr N --main PATH --candidate PATH   (AMEND in the environment)
      Merge a sandbox amendment when it is safe to, and verify again the changes it was for.
  bsf sandbox release   (AMEND in the environment)
      An amendment that never reached a trial: its reports wait again, the attempt not counted.
  bsf dashboard-link --repo owner/name
      Print the link that opens the shared dashboard on that repository, with
      the repository already filled in at sign-in. Exits non-zero, saying why,
      when the dashboard has not been published yet.
  bsf settings [--set id=value[,id=value]] [--root PATH]
      Show the settings a person may change, or change some (budget, shares,
      auto-merge, cleanup PRs and time). The setup skill uses this instead of
      editing any file by hand.
  bsf models
      Emit each role's model and the gardening budget from factory.yaml as step outputs.

  bsf dashboard [--port N] [--dir PATH]
      Serve the dashboard from this machine, on the loopback interface only.
      It is a static export that talks to GitHub from your browser, so there
      is nothing else to run and no server sees your token.

  bsf context merge-intent --existing PATH --incoming PATH --out PATH
  bsf doctor [--root PATH] [--repo OWNER/REPO] [--json] [--quiet] [--fix-modes]
      What is wrong with an installed factory: missing definition, role or
      context files, a guardrail file that no longer validates, a missing
      workflow, a lock file too stale for gh-aw to run, and — with --repo — a
      missing secret or variable and whether the data ref exists. Changes
      nothing: the skill's repair mode diagnoses before it touches anything.

  bsf contribute-corrections [--repo-path PATH] [--exclude ID,ID] [--out PATH]
      For a teammate: mine the corrections on *your* machine and write them to
      a file. Submits nothing. The ideas come from your own agent sessions, so
      you read the file, delete anything you would rather not share, and then:

  bsf contribute-corrections --submit [--from PATH] [--repo OWNER/REPO]
      Open a PR adding what is left in that file to the factory's guardrail list
      as proposals. Only adds: an idea already in the list, or one people
      turned down, is left alone.

  bsf score --runs PATH --out PATH [--repeat N]
      Grade runs against their pipeline's rubric and the shared one, on
      promptfoo's LLM-rubric graders. Reports a criterion whose repeats
      disagree instead of routing it.

  bsf validate SCHEMA FILE
      Validate a file against one of the shared schemas.

  bsf schemas
      List the schemas this runner reads and writes.

  bsf version

Environment:
  GITHUB_REPOSITORY   owner/name (set by Actions; from a checkout it is read from the origin remote)
  GH_TOKEN            the job's installation token
  FACTORY_APP_LOGINS  comma-separated App logins whose approvals never count
`;

type Args = Readonly<Record<string, string | boolean>>;

function parse(argv: readonly string[]): { readonly command: string[]; readonly args: Args } {
  const command: string[] = [];
  const args: Record<string, string | boolean> = {};
  let i = 0;
  for (; i < argv.length; i++) {
    const a = argv[i]!;
    if (a.startsWith("--")) break;
    command.push(a);
  }
  for (; i < argv.length; i++) {
    const a = argv[i]!;
    if (!a.startsWith("--")) continue;
    const key = a.slice(2);
    const next = argv[i + 1];
    if (next !== undefined && !next.startsWith("--")) {
      args[key] = next;
      i++;
    } else {
      args[key] = true;
    }
  }
  return { command, args };
}

function requireRepo(): string {
  const repo = process.env["GITHUB_REPOSITORY"];
  if (repo !== undefined && repo !== "") return repo;
  // Outside Actions there is no GITHUB_REPOSITORY, but the checkout's origin says which repository.
  const inferred = repoFromCheckout();
  if (inferred === null) {
    die("could not tell which repository: GITHUB_REPOSITORY is not set and this directory has no GitHub origin remote. Run it inside a checkout, or set GITHUB_REPOSITORY=owner/name.");
  }
  return inferred;
}

/** owner/name from the origin remote of the current directory's checkout, or null. */
function repoFromCheckout(): string | null {
  try {
    const out = execFileSync("git", ["remote", "get-url", "origin"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });
    return repoSlug(out);
  } catch {
    return null;
  }
}

function appLogins(): readonly string[] {
  const raw = process.env["FACTORY_APP_LOGINS"] ?? "";
  return raw.split(",").map((s) => s.trim()).filter((s) => s !== "");
}

function die(message: string): never {
  process.stderr.write(`bsf: ${message}\n`);
  process.exit(2);
}

/** Set an Actions step output, when running in Actions. Outside Actions it goes to stderr: stdout is the command's own answer (a `--json` report must parse). */
function setOutput(name: string, value: string): void {
  const file = process.env["GITHUB_OUTPUT"];
  if (file === undefined) {
    process.stderr.write(`${name}=${value}\n`);
    return;
  }
  // Multiline-safe form, so a value with newlines does not break the file.
  const delim = `__bsf_${Math.random().toString(36).slice(2)}`;
  appendFileSync(file, `${name}<<${delim}\n${value}\n${delim}\n`);
}

async function main(argv: readonly string[]): Promise<number> {
  const { command, args } = parse(argv);
  const [first, second] = command;

  // Workflows call this right after putting the vendored runner on PATH, so a
  // missing or broken bundle fails at that step with a clear line, not three
  // steps later inside whatever command needed it.
  if (args["version"] === true) {
    process.stdout.write(`${VERSION}\n`);
    return 0;
  }

  if (first === undefined || args["help"] === true || first === "help") {
    process.stdout.write(USAGE);
    return 0;
  }

  // A command whose needs are not met stops here and says what is missing. It
  // never carries on in a smaller mode: that hid a missing model key for as
  // long as the factory has run. The needs are written down in one table.
  // Under the test runner the environment is the test's own, so it is skipped.
  if (process.env["VITEST"] === undefined) {
    const unmet = unmetNeeds(command, args, process.env, (p) => {
      try {
        return statSync(p).isDirectory() ? "dir" : "file";
      } catch {
        return null;
      }
    });
    if (unmet.length > 0) die(unmet.join("\n"));
  }

  switch (first) {
    case "version":
      process.stdout.write(`${VERSION}\n`);
      return 0;

    case "schemas": {
      for (const n of SCHEMA_NAMES) process.stdout.write(`${n}/${SCHEMA_MAJOR[n]}\n`);
      return 0;
    }

    case "validate": {
      const [, name, file] = command;
      if (name === undefined || file === undefined) die("usage: bsf validate SCHEMA FILE");
      if (!(SCHEMA_NAMES as readonly string[]).includes(name)) {
        die(`unknown schema ${name}. Run \`bsf schemas\` for the list.`);
      }
      const text = readFileSync(file, "utf8");
      const doc: unknown = file.endsWith(".json") ? JSON.parse(text) : parseYaml(text);
      try {
        assertValid(name as SchemaName, doc);
        process.stdout.write(`${file} is a valid ${name}\n`);
        return 0;
      } catch (err) {
        process.stderr.write(`${(err as Error).message}\n`);
        return 1;
      }
    }

    case "intake":
      return intakeCommand(args);

    case "run":
      return runCommand(second, args, command[2]);

    case "rollup":
      return rollupCommand(args);

    case "budget":
      if (second === "reserve") return budgetReserveCommand(args);
      if (second === "settle") return budgetSettleCommand(args);
      if (second === "measure") return budgetMeasureCommand(args);
      if (second === "status") return budgetStatusCommand();
      if (second === "verify") return budgetVerifyCommand();
      if (second === "minutes") return budgetMinutesCommand();
      if (second !== "check") die("usage: bsf budget check|reserve|measure|settle|status|verify|minutes");
      return budgetCommand(args);

    case "merge-queue":
      return mergeCommand(args);

    case "quota": {
      if (second !== "wait") die("usage: bsf quota wait");
      process.stdout.write(`${await new GitHub({ repo: requireRepo() }).waitForQuota()}\n`);
      return 0;
    }

    case "garden":
      return gardenCommand(second, args);

    case "conflicts":
      if (second !== "scan" && second !== "context" && second !== "button") {
        die("usage: bsf conflicts scan | context WORK_ITEM --out DIR | button --pr N");
      }
      return conflictsCommand(args, second, command[2]);

    case "review":
      return reviewCommand(second, args);

    case "sync-settings":
      return syncCommand(args);

    case "enforcement": {
      // `bsf enforcement detect [--file PATH]`: write what this repo can enforce
      // into factory.yaml, so the dashboard knows before the first rollup.
      if (second !== "detect") die("usage: bsf enforcement detect [--file PATH]");
      const file = typeof args["file"] === "string" ? args["file"] : ".factory/definition/factory.yaml";
      if (!existsSync(file)) die(`${file} does not exist`);
      const gh = new GitHub({ repo: requireRepo() });
      const { detectEnforcement, withBranchProtection } = await import("./lib/enforcement.js");
      const value = await detectEnforcement(gh, await gh.defaultBranch());
      writeFileSync(file, withBranchProtection(readFileSync(file, "utf8"), value));
      process.stdout.write(`enforcement: branch_protection ${value}${value === "off" ? " (this plan cannot require checks; the factory audits instead)" : ""}\n`);
      return 0;
    }

    case "attribution":
      // One place for the credit line, so every surface that shows it — the
      // dashboard, the setup PR, the bootstrap PR — says the same thing, and a
      // product added to PRODUCTS reaches all of them.
      process.stdout.write(`${(await import("./lib/brand.js")).attributionMarkdown()}\n`);
      return 0;
    case "audit":
      return auditCommand(args);
    case "scan-asset-hosts":
      return scanAssetHostsCommand(args);
    case "repo-prose":
      return repoProseCommand(args);
    case "media": {
      if (second !== "ensure-ffmpeg") die("usage: bsf media ensure-ffmpeg --dir DIR[,DIR]");
      const { ensureFfmpeg } = await import("./commands/ensure-ffmpeg.js");
      const raw = args["dir"];
      const dirs = typeof raw === "string" ? raw.split(",").map((d) => d.trim()).filter((d) => d !== "") : [];
      ensureFfmpeg({ dirs });
      // Never fails the job: the report that follows says when a video could not be encoded.
      return 0;
    }
    case "comment":
    case "retry": {
      // Through the API, never a shell: Git Bash turns a leading "/" into a path.
      const { bodyFrom, numberOf, postComment, resolveRepo, retryBody } = await import("./commands/post-comment.js");
      const n = numberOf(second);
      if (n === null) die(`usage: bsf ${first} <issue or PR number> ${first === "retry" ? "[--why TEXT]" : "(--body TEXT | --body-file FILE)"} [--repo owner/name]`);
      const repo = resolveRepo(typeof args["repo"] === "string" ? args["repo"] : undefined);
      if (repo === null) die("could not tell which repository: pass --repo owner/name");
      const body = first === "retry" ? retryBody(typeof args["why"] === "string" ? args["why"] : undefined) : bodyFrom(args);
      if (body === null) die("give the comment with --body TEXT or --body-file FILE (- reads stdin)");
      const gh = new GitHub({ repo });
      if (first === "retry") {
        const { retryForecast } = await import("./commands/post-comment.js");
        const { FactoryStore } = await import("./lib/store.js");
        // Saying what will happen only helps; a failed read does not stop the retry.
        const said = await (async () => {
          const issue = await gh.get<{ state: string; pull_request?: unknown }>(`repos/${repo}/issues/${n}`);
          return retryForecast(await new FactoryStore(gh).ledger(nowIso()), n, { state: issue.state, isPull: issue.pull_request !== undefined });
        })().catch(() => null);
        if (said !== null) process.stdout.write(`${said}\n`);
      }
      const url = await postComment(gh, n, body);
      process.stdout.write(`${first === "retry" ? "asked the factory to retry" : "commented"}: ${url}\n`);
      return 0;
    }
    case "request": {
      const { requestInputs, fileRequest } = await import("./commands/request.js");
      const { resolveRepo } = await import("./commands/post-comment.js");
      const made = requestInputs(args["title"], args["body"], args["kind"]);
      if ("why" in made) die(made.why);
      const repo = resolveRepo(typeof args["repo"] === "string" ? args["repo"] : undefined);
      if (repo === null) die("could not tell which repository: pass --repo owner/name");
      process.stdout.write(`${await fileRequest(made.ok, { gh: new GitHub({ repo }) })}\n`);
      return 0;
    }
    case "agent-block": {
      if (second !== "write") die("usage: bsf agent-block write --text FILE [--root DIR] [--create FILE] [--dry-run]");
      const text = args["text"];
      if (typeof text !== "string" || !existsSync(text)) die("usage: bsf agent-block write --text FILE [--root DIR] [--create FILE] [--dry-run]: --text names the file holding the note's words");
      const { writeBlock, describeBlockWrite, fileForHarness } = await import("./commands/agent-block.js");
      const dry = args["dry-run"] === true;
      const done = writeBlock(
        typeof args["root"] === "string" ? args["root"] : process.cwd(),
        readFileSync(text, "utf8"),
        typeof args["create"] === "string" ? args["create"] : fileForHarness(process.env),
        dry,
      );
      process.stdout.write(`${describeBlockWrite(done, dry)}\n`);
      return 0;
    }
    case "dispatch": {
      const { dispatchTarget, numberOf, resolveRepo } = await import("./commands/post-comment.js");
      const n = numberOf(second);
      if (n === null) die("usage: bsf dispatch <issue or PR number> [--repo owner/name]");
      const repo = resolveRepo(typeof args["repo"] === "string" ? args["repo"] : undefined);
      if (repo === null) die("could not tell which repository: pass --repo owner/name");
      const gh = new GitHub({ repo });
      const { FactoryStore } = await import("./lib/store.js");
      const t = dispatchTarget(await new FactoryStore(gh).ledger(nowIso()), n);
      if ("why" in t) die(t.why);
      const { dispatchRun } = await import("./commands/dispatch-run.js");
      const sent = await dispatchRun({ gh, workItem: t.workItem });
      if (!sent.sent) die(sent.why);
      process.stdout.write(`started ${t.workItem}; follow it with: bsf watch ${n}\n`);
      return 0;
    }
    case "browser": {
      if (second !== "serve") die("usage: bsf browser serve [--port N]");
      const { browserServe } = await import("./commands/browser-host.js");
      const port = args["port"] === undefined ? undefined : Number(args["port"]);
      await browserServe({ root: process.cwd(), ...(port === undefined ? {} : { port }) });
      // Never fails the job: without it the browser runs where it always did.
      return 0;
    }
    case "prose-budget":
      return proseBudgetCommand(args);
    case "uninstall":
      return uninstallCommand(args);
    case "brainstorm":
      return brainstormCommand(second, args);
    case "talk":
      return talkCommand(second, args);
    case "watch":
      return watchCommand(second, args);
    case "live":
      return liveCommand(second, args);

    case "models":
      return modelsCommand();
    case "settings":
      return settingsCommand(args);
    case "dashboard-link":
      return dashboardLinkCommand(args);
    case "sandbox":
      return sandboxCommandCli(second, args, command[2], command[3]);
    case "env":
      return (await import("./commands/env-command.js")).envCommand(second, args);
    case "credentials":
      return (await import("./commands/credentials.js")).credentialsCommand(second, args);
    case "upgrade":
      return (await import("./commands/upgrade-command.js")).upgradeCommand(second, args);
    case "setup":
      return (await import("./commands/setup-command.js")).setupCommand(second, args, command.slice(2));
    case "surfaces":
      return (await import("./commands/surfaces-command.js")).surfacesCommand(second, args);
    case "guardrail-finder": {
      const g = await import("./commands/guardrail-finder.js");
      if (second === "collect") {
        const r = g.collect({ root: process.cwd(), out: requireOut(args, "usage: bsf guardrail-finder collect --out DIR") });
        process.stdout.write(`${r.guardrails} guardrail(s) and ${r.changes} recent change(s) written for the finder\n`);
        return 0;
      }
      if (second !== "file" || typeof args["from"] !== "string") die("usage: bsf guardrail-finder collect --out DIR | bsf guardrail-finder file --from PATH [--plan]");
      const r = await g.fileFinderItem({ gh: new GitHub({ repo: requireRepo() }), now: nowIso(), from: args["from"], ...(args["plan"] === true ? { plan: true } : {}) });
      process.stdout.write(`${r.why}\n`);
      return 0;
    }
    case "picture": {
      const cfg = await factoryConfig();
      return (await import("./commands/picture-command.js")).pictureCommand(second, args, {
        gh: new GitHub({ repo: requireRepo() }),
        refreshDays: cfg.context?.refresh_days ?? 4,
        now: nowIso(),
        setOutput,
      });
    }
    case "evidence":
      return (await import("./commands/evidence-command.js")).evidenceCommand(second, args);
    case "look":
      return (await import("./commands/look-command.js")).lookCommand(command.slice(1), args);
    case "sheet":
      return (await import("./commands/sheet-command.js")).sheetCommand(command.slice(1), args);
    case "check":
      return (await import("./commands/check-command.js")).checkCommand(args);
    case "practice":
      return practiceCommand(second, command.slice(2));
    case "recompile-prepare":
      return recompilePrepareCommand();

    case "dashboard":
      return dashboardCommand(args);

    case "doctor":
      return doctorCommand(args);
    case "context": {
      // `bsf context merge-intent --existing PATH --incoming PATH --out PATH`:
      // the person's "Product intent (from you)" block survives the setup
      // workflow rewriting the rest of fundamentals.md.
      if (second !== "merge-intent") die("usage: bsf context merge-intent --existing PATH --incoming PATH --out PATH");
      const incoming = args["incoming"];
      const out = args["out"];
      if (typeof incoming !== "string" || typeof out !== "string") die("usage: bsf context merge-intent --existing PATH --incoming PATH --out PATH");
      const existing = typeof args["existing"] === "string" && existsSync(args["existing"]) ? readFileSync(args["existing"], "utf8") : null;
      const { mergeProductIntent } = await import("./lib/product-intent.js");
      writeFileSync(out, mergeProductIntent(existing, readFileSync(incoming, "utf8")));
      return 0;
    }

    case "contribute-corrections":
      return contributeCorrectionsCommand(args);

    case "schema-surface":
      return schemaSurfaceCommand(args);

    case "local-hook":
      return localHookCommand(args);

    case "step-report":
      return stepReportCommand(args);

    case "mine-corrections":
      return mineCommand(args);

    case "assess":
      if (second === "write") return assessWriteCommand(args);
      if (second !== "check" && second !== "fundamentals") {
        die("usage: bsf assess write --from FILE [--root DIR] | bsf assess check [--root DIR] | bsf assess fundamentals [--root DIR]");
      }
      return assessCommand(args, second === "fundamentals");

    case "score":
      return scoreCommand(args);

    case "fetch-work-item":
      return fetchWorkItemCommand(command[1], args);

    case "write-spec":
      return writeSpecCommand(command[1], args);

    case "spec":
      if (second !== "check") die("usage: bsf spec check --file PATH [--pipeline P]");
      return specCheckCommand(args);

    case "journeys":
      return journeysCommand(second);
    case "guardrails": {
      // `bsf guardrails record [--out PATH]`: baseline what the repo's own
      // checkers report today, per rule and per file, for setup's PR.
      // `bsf guardrails require-zero [--file PATH]`: setup is not finished
      // while any recorded count is above zero.
      if (second === "require-zero") return guardrailsRequireZero(typeof args["file"] === "string" ? args["file"] : ".factory/guardrails/baselines.json");
      if (second === "decide") {
        const { decideCommand } = await import("./commands/guardrails-decide.js");
        return decideCommand(args, process.cwd(), nowIso());
      }
      if (second === "check" || second === "prove" || second === "brief" || second === "summary") {
        const { guardrailsListCommand } = await import("./commands/guardrails-command.js");
        const { anthropicComplete } = await import("./commands/chief-of-staff.js");
        const key = process.env["ANTHROPIC_API_KEY"] ?? "";
        let complete: import("./commands/chief-of-staff.js").Complete | null = null;
        if (second === "prove" && key !== "") complete = anthropicComplete(key, modelFor(await factoryConfig(), "judge"));
        return guardrailsListCommand(second, args, { root: process.cwd(), complete });
      }
      if (second !== "record") die("usage: bsf guardrails check | prove [--id ID] | brief [--role R --work-item FILE --files F --surfaces S] | summary | decide --id ID --accept|--reject | record [--out PATH] | require-zero [--file PATH]");
      const { runStaticTools, baselinesFrom, measuredCounts } = await import("./commands/gates-run.js");
      const out = typeof args["out"] === "string" ? args["out"] : ".factory/guardrails/baselines.json";
      // Setup records this from its own candidate sandbox, in the checkout:
      // the checkers it declared are part of what it is baselining.
      const candidate = loadManifestAt(join(process.cwd(), ".factory/sandbox/manifest.json"));
      const checks = candidate.kind === "ok" ? candidate.manifest.static_checks ?? [] : [];
      const env = closedEnv(process.cwd());
      const { results, unavailable } = await runStaticTools(process.cwd(), env === null ? { checks } : { checks, env });
      const existing = existsSync(out)
        ? (JSON.parse(readFileSync(out, "utf8")) as import("./lib/types.js").Baselines)
        : ({ schema: "baselines/1", rules: {} } as import("./lib/types.js").Baselines);
      const next = baselinesFrom(existing, measuredCounts(results), nowIso());
      const { assertValid } = await import("./lib/schema.js");
      assertValid("baselines", next);
      mkdirSync(dirname(out), { recursive: true });
      writeFileSync(out, `${JSON.stringify(next, null, 2)}\n`);
      const total = Object.values(next.rules).reduce((a, r) => a + r.count, 0);
      process.stdout.write(
        `baselined ${Object.keys(next.rules).length} rule(s), ${total} existing violation(s), from ${results.map((r) => r.tool).join(", ") || "no checker"}\n`,
      );
      for (const u of unavailable) process.stdout.write(`  ${u.tool} could not run: ${u.detail.split("\n")[0] ?? ""}\n`);
      setOutput("violations", String(total));
      return 0;
    }

    case "write-triage":
      return writeTriageCommand(command[1], args);

    case "fetch-gate-failures":
      return fetchGateFailuresCommand(command[1], args);

    case "acceptance":
      return acceptanceCliCommand(args);

    case "fetch-artifact":
      return fetchArtifactCommand(command[1], args);

    case "store-media":
      return storeMediaCommand(args);

    case "report":
      return reportCommand(second, args);


    case "harden-context":
      return hardenContextCommand(command[1], args);

    case "review-collect":
      return reviewCollectCommand(args);

    case "review-write":
      return reviewWriteCommand(args);

    case "policy": {
      const prRaw = args["pr"];
      if (typeof prRaw !== "string") die("usage: bsf policy --pr N");
      const pr = Number(prRaw);
      if (!Number.isInteger(pr) || pr < 1) die(`--pr must be a positive integer, got ${prRaw}`);

      const checkName = typeof args["report-check"] === "string" ? args["report-check"] : "factory/policy";
      const gh = new GitHub({ repo: requireRepo() });
      const result = await runPolicyCommand({
        gh,
        loader: new DiskLoader(),
        pr,
        checkName,
        appLogins: appLogins(),
        report: args["report-check"] !== undefined,
      });

      if (result.conclusion === "success") {
        process.stdout.write("policy: pass\n");
        for (const n of result.notes) process.stdout.write(`  note: ${n}\n`);
        return 0;
      }
      const { awaitingApproval } = await import("./commands/policy-run.js");
      if (awaitingApproval(result)) {
        // Waiting is not failing: the job stays green and factory/policy
        // stays yellow until a trusted person approves.
        process.stdout.write("policy: awaiting a trusted approval\n");
        for (const f of result.failures) process.stdout.write(`  ${f.kind}: ${f.message}\n`);
        return 0;
      }
      process.stdout.write("policy: fail\n");
      for (const f of result.failures) {
        process.stdout.write(`  ${f.kind}: ${f.message}\n`);
      }
      for (const n of result.notes) process.stdout.write(`  note: ${n}\n`);
      return 1;
    }

    case "gates": {
      if (second === "static") return await gatesStatic(args);
      if (second === "formal") return await gatesFormal(args);
      if (second === "coverage") return await gatesCoverage(args);
      if (second === "record") return gatesRecord(args);
      if (second === "tests") return await gatesTests(args);
      if (second === "reverify") {
        // `bsf gates reverify --pr N --sha SHA`: run the failed jobs of the
        // commit's gates again, after the run that asked for it has ended.
        const sha = typeof args["sha"] === "string" ? args["sha"] : "";
        if (sha === "") die("usage: bsf gates reverify --pr N --sha SHA");
        const { rerunFailedGates } = await import("./commands/verdict.js");
        const said = await rerunFailedGates({ gh: new GitHub({ repo: requireRepo() }), sha, waitMs: 15 * 60_000, pollMs: 15_000 });
        process.stdout.write(`${said}\n`);
        return 0;
      }
      if (second !== "plan") die("usage: bsf gates plan|static|formal|coverage|tests|record|reverify");
      const ev = gateEvent();
      const commit = typeof args["commit"] === "string" ? args["commit"] : ev.sha;
      // A label is a reason to judge only when it is the one that asks for
      // verification. Others — the factory's own factory:cleared among them —
      // change nothing about the change, and re-judging on them recorded a
      // second, different verdict on a commit already judged; the App's label
      // events also cannot check the PR out for the verifier.
      const verifyLabelName = typeof args["verify-label"] === "string" ? args["verify-label"] : "factory:verify";
      const judge = ev.action !== "labeled" || ev.label === verifyLabelName;
      setOutput("judge", String(judge));
      if (!judge) {
        process.stdout.write(`the ${ev.label} label changes nothing about this change; not judging it again\n`);
        return 0;
      }
      if (commit === "" || commit === "HEAD") die("no commit: pass --commit SHA or run inside Actions");
      // The factory's own change is a factory/ branch its App opened. Anyone
      // can name a branch factory/, so the author has to be a bot as well.
      const isFactoryChange = ev.headRef.startsWith("factory/") && (ev.pr === 0 || ev.authorIsBot);
      const actor =
        args["actor"] === "human" ? "human"
          : args["actor"] === "agent" ? "agent"
            : (await isSetupGate(ev)) ? "setup"
              : isFactoryChange ? "agent" : "human";
      const labels = typeof args["labels"] === "string" ? args["labels"].split(",") : ev.labels;
      const verifyLabel =
        typeof args["verify-label"] === "string" ? args["verify-label"] : "factory:verify";

      // A gate that already passed on this commit — its check runs say so —
      // re-runs nothing. Read from GitHub, which keeps them; a file in the
      // checkout would be gone when the job ended.
      const checked: readonly ("static" | "formal" | "verification")[] = await readOrSay(
        "the check runs already on this commit",
        async () => checkedFromCheckRuns(await new GitHub({ repo: requireRepo() }).checkRunsFor(commit)),
        [],
        "Every gate runs again rather than one being skipped on a guess.",
      );
      // Verification is done only when an earlier run on this commit recorded
      // the verifier's own pass; passed tests do not stand in for it.
      const agentVerified = await readOrSay(
        "whether the verifier already passed this commit",
        async () => {
          const { agentVerifiedOn } = await import("./commands/verdict.js");
          const gh = new GitHub({ repo: requireRepo() });
          const r = await gh.get<{ check_runs: import("./commands/verdict.js").GatesCheckRun[] }>(
            `repos/${gh.repo}/commits/${commit}/check-runs?check_name=${encodeURIComponent(GATES_CHECK)}&filter=all&per_page=100`,
          );
          return agentVerifiedOn(r.check_runs);
        },
        false,
        "The verifier runs again rather than being skipped on a guess.",
      );
      const plan = planGates({
        commit,
        agentVerified,
        actor,
        labels,
        alreadyChecked: { [commit]: checked },
        isUpdateFromMain: args["update-from-main"] === true,
        mainTouchesFeatureFolders: args["touches-feature-folders"] === true,
        verifyLabel,
      });

      setOutput("static", String(plan.static));
      // The proofs job costs a checkout and a cache restore, so it starts only
      // when a proof can apply to this change. A list that cannot be read, or
      // a change that cannot be compared, starts it too: it says why.
      setOutput("formal", String(plan.formal && (await formalCanApply(args))));
      setOutput("tests", String(plan.tests));
      setOutput("coverage", String(plan.coverage));
      setOutput("commit", commit);
      setOutput("pr_number", String(ev.pr));
      {
        const loadedM = loadManifest(process.cwd());
        setOutput("host_access", String(loadedM.kind === "ok" && servesOnHost(loadedM.manifest, trustedRoot() ?? process.cwd())));
      }
      // The verifier checks a factory change against its work item's spec.
      // The run links its PR to the item as soon as the build opens it; wait
      // a little for that link rather than verify against nothing.
      let workItem = "";
      // A factory PR that touches only .factory/ and has no request linked to
      // it (setup, a sandbox amendment) has nothing for the verifier to check
      // against, and policy already requires a person to approve it. A
      // definition change from a /practice comment has a request: the verifier
      // checks the change does what the comment asked (fix 1), and a person
      // still merges it.
      let definitionOnly = false;
      if (plan.agentVerification && actor === "agent" && ev.pr > 0) {
        const files = await readOrSay("the files this PR changes", () => new GitHub({ repo: requireRepo() }).pullFiles(ev.pr), [], "It is treated as a change to more than the factory's own files, so the verifier checks it.");
        if (files.length > 0 && files.every((f) => f.filename.startsWith(".factory/"))) {
          // One look, no waiting: setup's PR has no request, and waiting for one would only slow it.
          const { FactoryStore } = await import("./lib/store.js");
          // No catch: a list that cannot be read must not look like "no request is linked", which skips the verifier.
          const ledger = await new FactoryStore(new GitHub({ repo: requireRepo() })).ledger(nowIso());
          workItem = ledger.open.find((o) => o.pr === ev.pr)?.work_item ?? "";
          definitionOnly = workItem === "";
          if (definitionOnly) {
            process.stdout.write("  this PR changes only .factory/ and no request is linked to it: not agent-verified; a person approves it under policy\n");
          }
        }
      }
      if (plan.agentVerification && actor === "agent" && ev.pr > 0 && !definitionOnly) {
        const { FactoryStore } = await import("./lib/store.js");
        const store = new FactoryStore(new GitHub({ repo: requireRepo() }));
        for (let i = 0; i < 20 && workItem === ""; i++) {
          const ledger = await readOrSay("the list of open requests", () => store.ledger(nowIso()), null, "Looking again.");
          workItem = ledger?.open.find((o) => o.pr === ev.pr)?.work_item ?? "";
          if (workItem === "") await new Promise((r) => setTimeout(r, 15_000));
        }
        if (workItem === "") process.stdout.write(`  no work item is linked to PR #${ev.pr}, so there is no spec to verify against\n`);
      }
      setOutput("work_item", workItem);
      // A factory change with no item to verify against does not pass by
      // skipping verification: the verifier runs and fails for want of a
      // spec. A human PR asking for it with the label gets it when it is
      // linked to an item, and is told otherwise.
      setOutput("agent_verification", String(plan.agentVerification && !definitionOnly && (actor === "agent" || workItem !== "")));
      for (const r of plan.reasons) process.stdout.write(`  ${r}\n`);
      return 0;
    }

    default:
      die(`unknown command: ${[first, second].filter(Boolean).join(" ")}\n\n${USAGE}`);
  }
}

/* ------------------------------------------------------------- gate commands */

function baseRef(args: Args): string {
  const named = typeof args["base"] === "string" ? args["base"] : process.env["GITHUB_BASE_REF"] ? `origin/${process.env["GITHUB_BASE_REF"]}` : "origin/HEAD";
  return branchPoint(named);
}


interface GateEvent {
  /** The commit a verdict belongs to: a PR's head, not the merge commit Actions checks out. */
  readonly sha: string;
  readonly action?: string;
  readonly label?: string;
  readonly pr: number;
  readonly headRef: string;
  readonly authorIsBot: boolean;
  readonly labels: readonly string[];
}

/** What the event that started this job says about the change being judged. */
function gateEvent(): GateEvent {
  let p: {
    pull_request?: { number?: number; head?: { sha?: string; ref?: string }; user?: { type?: string; login?: string }; labels?: { name?: string }[] };
    merge_group?: { head_sha?: string; head_ref?: string };
    action?: string;
    label?: { name?: string };
  } = {};
  const path = process.env["GITHUB_EVENT_PATH"];
  if (path !== undefined && existsSync(path)) {
    try {
      p = JSON.parse(readFileSync(path, "utf8")) as typeof p;
    } catch {
      /* no payload: fall back to the environment */
    }
  }
  const pr = p.pull_request;
  if (pr?.head?.sha !== undefined) {
    return {
      sha: pr.head.sha,
      ...(p.action === undefined ? {} : { action: p.action }),
      ...(p.label?.name === undefined ? {} : { label: p.label.name }),
      pr: pr.number ?? 0,
      headRef: pr.head.ref ?? "",
      authorIsBot: pr.user?.type === "Bot" || /\[bot\]$/.test(pr.user?.login ?? ""),
      labels: (pr.labels ?? []).map((l) => l.name ?? "").filter((n) => n !== ""),
    };
  }
  const sha = p.merge_group?.head_sha ?? process.env["GITHUB_SHA"] ?? "HEAD";
  const ref = (process.env["GITHUB_REF"] ?? "").replace(/^refs\/heads\//, "");
  return { sha, pr: 0, headRef: p.merge_group?.head_ref ?? ref, authorIsBot: false, labels: [] };
}

/**
 * Whether the gates are running for the factory's own setup PR.
 *
 * ev: the event the gate is running for.
 * Returns true for the setup PR itself, and for the native merge queue's
 * temporary branch of one. A queue branch names only the PR's number, so the
 * PR is read from GitHub; when it cannot be read the answer is false, which
 * holds the change to every gate.
 */
async function isSetupGate(ev: GateEvent): Promise<boolean> {
  const repo = process.env["GITHUB_REPOSITORY"];
  const gh = repo !== undefined && repo !== "" ? new GitHub({ repo }) : null;
  const setupFinished = gh === null ? true : await readOrSay("whether setup has finished", () => gh.setupFinished(), true, "It is taken as finished, so this change is held to every gate.");
  if (isSetupChange(ev.headRef, ev.authorIsBot, ev.pr, setupFinished)) return true;
  const queued = queuedPullNumber(ev.headRef);
  if (queued === null || gh === null) return false;
  try {
    const pull = await gh.pull(queued);
    return isSetupChange(
      pull.head.ref ?? "",
      pull.user.type === "Bot" || /\[bot\]$/.test(pull.user.login),
      queued,
      setupFinished,
    );
  } catch {
    return false;
  }
}

function headSha(): string {
  return gateEvent().sha;
}

async function maybeReportCheck(
  args: Args,
  conclusion: "success" | "failure" | "neutral",
  title: string,
  summary: string,
  fallbackName: string,
): Promise<void> {
  // A failed gate's job log printed only "failed with exit 1" and the cause
  // was in the check run alone. Print its end here too.
  if (conclusion === "failure") process.stderr.write(gateFailureTail(title, summary));
  const name = typeof args["report-check"] === "string" ? args["report-check"] : null;
  if (name === null) return;
  const repo = process.env["GITHUB_REPOSITORY"];
  if (repo === undefined || repo === "") {
    process.stderr.write("bsf: --report-check needs GITHUB_REPOSITORY\n");
    return;
  }
  const gh = new GitHub({ repo });
  await gh.reportCheck({ name: name === "" ? fallbackName : name, headSha: headSha(), conclusion, title, summary });
}

/** The models that read a change against the written rules, when a key is here to pay for them. */
async function proseGateAI(): Promise<import("./commands/gates-prose.js").ProseAI | undefined> {
  const key = process.env["ANTHROPIC_API_KEY"] ?? "";
  if (key === "") return undefined;
  const { anthropicComplete } = await import("./commands/chief-of-staff.js");
  const { PRICES } = await import("./lib/prices.js");
  const { GATE_PROSE_ALLOWANCE_USD } = await import("./commands/gates-prose.js");
  const cfg = await factoryConfig();
  const flagModel = modelFor(cfg, "garden_flag");
  const confirmModel = modelFor(cfg, "garden_confirm");
  for (const m of [flagModel, confirmModel]) {
    if (PRICES[m] === undefined) die(`there is no list price for ${m}, so its spend cannot be capped. Set models.garden_flag and models.garden_confirm to priced models.`);
  }
  return {
    flag: anthropicComplete(key, flagModel),
    confirm: anthropicComplete(key, confirmModel),
    flagModel,
    confirmModel,
    allowanceUsd: GATE_PROSE_ALLOWANCE_USD,
  };
}

async function gatesStatic(args: Args): Promise<number> {
  const root = process.cwd();
  const base = baseRef(args);
  const disk = new DiskLoader(root);
  const beforeLoader = new RefLoader(base);

  const policy = await loadPolicy(disk);
  const prose = await proseGateAI();
  const result = await runStaticGate({
    root,
    policy,
    baselineBefore: await loadBaselines(beforeLoader),
    baselineAfter: await loadBaselines(disk),
    coverageBefore: await loadCoverage(beforeLoader),
    coverageAfter: await loadCoverage(disk),
    changedFiles: changedFilesSince(base),
    declared: await declaredChecks(),
    proseBase: base,
    guardrailsBefore: listFromText(await beforeLoader.read(GUARDRAILS_PATH)),
    guardrailsAfter: listFromText(await disk.read(GUARDRAILS_PATH)),
    ...(prose === undefined ? {} : { prose }),
  });

  process.stdout.write(`${result.summary}\n`);
  await maybeReportCheck(
    args,
    result.conclusion,
    result.conclusion === "success" ? "No new violations" : result.conclusion === "neutral" ? "Nothing checked" : "Static rules failed",
    result.summary,
    "factory/gate-static",
  );
  setOutput("conclusion", result.conclusion);
  return result.conclusion === "failure" ? 1 : 0;
}

async function formalCanApply(args: Args): Promise<boolean> {
  try {
    const root = process.cwd();
    const base = baseRef(args);
    const { anyFormalApplies } = await import("./commands/gates-formal.js");
    return anyFormalApplies(
      listFromText(await new DiskLoader(root).read(GUARDRAILS_PATH)),
      listFromText(await new RefLoader(base).read(GUARDRAILS_PATH)),
      changedFilesSince(base),
    );
  } catch {
    return true;
  }
}

/**
 * `bsf gates formal`: run the proofs this change can affect, each inside its
 * time limit, with no secrets in the checker's environment.
 */
async function gatesFormal(args: Args): Promise<number> {
  const root = process.cwd();
  const base = baseRef(args);
  const disk = new DiskLoader(root);
  const beforeLoader = new RefLoader(base);
  const { runFormalGate, closedRun, formalEnv, FORMAL_CACHE_ENV } = await import("./commands/gates-formal.js");
  const { homedir } = await import("node:os");
  const { parseGuardrails } = await import("./lib/guardrails.js");
  // A list that cannot be read is a failure here, not "nothing to prove".
  const text = await disk.read(GUARDRAILS_PATH);
  try {
    if (text !== null) parseGuardrails(text);
  } catch (e) {
    const said = `${GUARDRAILS_PATH} cannot be read, so no proof could run: ${e instanceof Error ? (e.message.split("\n")[0] ?? "") : String(e)}`;
    process.stdout.write(`${said}\n`);
    await maybeReportCheck(args, "failure", "A proof failed", said, "factory/gate-formal");
    return 1;
  }
  const cache = process.env[FORMAL_CACHE_ENV] ?? join(homedir(), ".cache", "factory-formal");
  const result = await runFormalGate({
    root,
    list: listFromText(await disk.read(GUARDRAILS_PATH)),
    before: listFromText(await beforeLoader.read(GUARDRAILS_PATH)),
    changedFiles: changedFilesSince(base),
    run: closedRun(formalEnv(cache)),
  });
  process.stdout.write(`${result.summary}\n`);
  await maybeReportCheck(
    args,
    result.conclusion,
    result.conclusion === "success" ? "Every proof held" : result.conclusion === "neutral" ? "Nothing to prove" : "A proof failed",
    result.summary,
    "factory/gate-formal",
  );
  setOutput("conclusion", result.conclusion);
  return result.conclusion === "failure" ? 1 : 0;
}

async function gatesCoverage(args: Args): Promise<number> {
  const root = process.cwd();
  const base = baseRef(args);
  const loaded = loadManifest(judgeRoot());
  const report = loaded.kind === "ok" ? loaded.manifest.coverage_report : undefined;
  // The PR's pipeline, from the ledger: gardening and hardening are held to
  // the coverage floor but not to diff coverage (fix 20).
  let pipeline: string | undefined;
  const prNumber = Number(args["pr"]);
  // The setup PR has no ledger entry. It is the change that sets the floor and
  // the lint fixes, so it is held to the floor and not to diff coverage.
  if (await isSetupGate(gateEvent())) {
    pipeline = "setup";
  } else if (prNumber > 0 && process.env["GITHUB_REPOSITORY"] !== undefined && process.env["GITHUB_REPOSITORY"] !== "") {
    try {
      const { FactoryStore } = await import("./lib/store.js");
      const store = new FactoryStore(new GitHub({ repo: process.env["GITHUB_REPOSITORY"] }));
      const led = await store.ledger(new Date().toISOString());
      pipeline = led.open.find((o: { pr?: number | null }) => o.pr === prNumber)?.pipeline;
    } catch {
      pipeline = undefined;
    }
  }
  const testCmd = sandboxCommand("test");
  // Tests judged by the repository's own check were not run here, so nothing
  // has written the report this gate reads: it is made now.
  const measure = sandboxCommandText("coverage");
  if (measure !== null && readCoverage(root, report) === null) {
    const { closedEnv } = await import("./commands/sandbox.js");
    const env = closedEnv(process.env["GITHUB_WORKSPACE"] ?? root);
    if (env !== null) {
      const build = sandboxCommandText("build");
      const ran = await runTestsGate({
        gh: new GitHub({ repo: process.env["GITHUB_REPOSITORY"] ?? "" }),
        commit: headSha(),
        existingCheck: null,
        command: build === null ? measure : `${build} && ${measure}`,
        root,
        env,
      });
      process.stdout.write(`${ran.summary}
`);
    }
  }
  const result = await runCoverageGate({
    root,
    ...(pipeline === undefined ? {} : { pipeline }),
    current: await loadCoverage(new DiskLoader(root)),
    changedFiles: changedFilesSince(base),
    changedLines: changedLinesSince(base),
    ...(report === undefined ? {} : { report }),
    repoHasTests: repoHasTests(root, testCmd.kind === "command" ? testCmd.command : null),
  });

  process.stdout.write(`${result.summary}\n`);
  await maybeReportCheck(
    args,
    result.conclusion,
    result.conclusion === "success" ? "Coverage held" : result.conclusion === "neutral" ? "No coverage report" : "Coverage failed",
    result.summary,
    "factory/gate-coverage",
  );
  setOutput("diff_pct", String(result.diff_pct ?? ""));
  setOutput("total_pct", String(result.total_pct ?? ""));
  return result.conclusion === "failure" ? 1 : 0;
}

/**
 * `bsf gates record` — report the one check branch protection requires.
 *
 * Protection required `factory/gates` while the gates reported only
 * `factory/gate-static`, `-tests` and `-coverage`, so with protection applied
 * every PR would have waited forever on a check nothing reported. This always
 * reports it, as the verdict over every gate the plan called for.
 */
async function gatesRecord(args: Args): Promise<number> {
  const result = (k: string): JobResult => {
    const v = args[k];
    return v === "success" || v === "failure" || v === "cancelled" || v === "skipped" ? v : "";
  };
  const planned = (k: string): boolean => args[k] === "true";
  const commit = typeof args["commit"] === "string" ? args["commit"] : headSha();
  // The verifier states its verdict in the report it stores, not by how its job
  // ended: a job that finished well can still have rejected the change. A
  // verdict only counts for the commit it was given on.
  let agent = result("agent");
  let agentNote: string | null = null;
  const workItem = typeof args["work-item"] === "string" ? args["work-item"] : "";
  // A job that ended well proves nothing by itself: only the verdict does, so
  // with no work item to hold one, or a verdict that cannot be read, the gate
  // fails.
  // A verifier the proxy stopped at its cap judged nothing, whatever it wrote
  // and however its job ended.
  let capped: import("./lib/budget-stop.js").BudgetStop | null = null;
  const actionsRun = process.env["GITHUB_RUN_ID"] ?? "";
  if (planned("plan-agent") && actionsRun !== "") {
    try {
      const { budgetStopOf } = await import("./commands/run-lifecycle.js");
      const { FactoryStore } = await import("./lib/store.js");
      capped = (await budgetStopOf(new FactoryStore(new GitHub({ repo: requireRepo() })), actionsRun, ["verifier"]))?.stop ?? null;
    } catch (e) {
      process.stdout.write(`could not read whether the verifier stopped on budget (${e instanceof Error ? e.message : String(e)})\n`);
    }
  }
  if (capped !== null) {
    const { budgetGateLine, budgetReason, budgetComment } = await import("./lib/budget-stop.js");
    agent = "failure";
    agentNote = budgetGateLine(capped);
    const pr = Number(args["pr"]);
    if (Number.isInteger(pr) && pr > 0) {
      const gh = new GitHub({ repo: requireRepo() });
      await gh
        .send("POST", `repos/${gh.repo}/issues/${pr}/comments`, { body: budgetComment(budgetReason("verifier", capped), pr) })
        .catch((e: unknown) => process.stdout.write(`could not comment on #${pr} (${e instanceof Error ? e.message : String(e)})\n`));
    }
  } else if (planned("plan-agent") && agent === "success") {
    const { verifierOutcome, agentGate } = await import("./commands/verdict.js");
    let outcome: import("./commands/verdict.js").VerifierOutcome = { verdict: null, findings: [], stored: null };
    try {
      if (workItem !== "") {
        const { FactoryStore } = await import("./lib/store.js");
        outcome = await verifierOutcome(new FactoryStore(new GitHub({ repo: requireRepo() })), workItem, commit);
      }
    } catch (e) {
      process.stdout.write(`could not read the verifier's verdict (${e instanceof Error ? e.message : String(e)})\n`);
    }
    // The acceptance job looks at what the change made. It stores its own answer; a job that
    // failed with none stored is the factory's fault, and never a pass.
    const acceptanceJob = result("acceptance");
    if (planned("plan-agent") && (acceptanceJob === "failure" || acceptanceJob === "cancelled") && outcome.acceptanceFault === undefined) {
      const { faultSentence } = await import("./lib/acceptance.js");
      outcome = { ...outcome, acceptanceFault: faultSentence("its job ended without storing an answer. The factory-gates run on this commit has its log") };
    }
    const g = agentGate(agent, outcome);
    agent = g.result;
    agentNote = g.note;
    // The findings go on the PR now, before anything that keeps the books,
    // so a later crash cannot leave the PR red with no reason a person can see.
    const pr = Number(args["pr"]);
    if (Number.isInteger(pr) && pr > 0) {
      const { postVerdict } = await import("./commands/verdict-comment.js");
      process.stdout.write(`${await postVerdict(new GitHub({ repo: requireRepo() }), pr, commit, outcome)}\n`);
    }
  }
  const verdict = summarizeGates({
    planned: { static: planned("plan-static"), formal: planned("plan-formal"), verification: planned("plan-verification"), agent: planned("plan-agent") },
    results: { static: result("static"), formal: result("formal"), verification: result("verification"), agent },
  });
  const lines = agentNote === null ? verdict.lines : [...verdict.lines, agentNote];
  process.stdout.write(`${GATES_CHECK}: ${verdict.conclusion}\n${lines.map((l) => `  ${l}`).join("\n")}\n`);
  await new GitHub({ repo: requireRepo() }).reportCheck({
    name: GATES_CHECK,
    headSha: commit,
    conclusion: verdict.conclusion,
    title: verdict.conclusion === "success" ? "Every planned gate passed" : "A planned gate did not pass",
    summary: lines.join("\n"),
  });
  if (verdict.conclusion === "success") await clearAfterGates(commit);
  // A verifier that never started, because a gate before it failed, has no
  // report to be missing: that gate is the news.
  await rejudgeWaitingReport(Number(args["pr"]), workItem, commit, planned("plan-agent"), result("agent") === "skipped" && verdict.conclusion !== "success");
  return verdict.conclusion === "success" ? 0 : 1;
}

/**
 * A PR report left waiting for the gates is judged now that they have
 * reported. Without this a PR that no later step publishes (a hardening PR, a
 * PR whose run had nothing more to do) would show "Waiting for the gates" for
 * good. Never fails the gates: the next publish tries again.
 */
async function rejudgeWaitingReport(pr: number, workItem: string, commit: string, agentPlanned: boolean, agentSkipped: boolean): Promise<void> {
  if (!Number.isInteger(pr) || pr <= 0 || workItem === "") return;
  try {
    const gh = new GitHub({ repo: requireRepo() });
    const { publishReport, REPORT_CHECK } = await import("./commands/pr-report.js");
    const runs = await gh.get<{ check_runs: { name: string; status: string }[] }>(
      `repos/${gh.repo}/commits/${commit}/check-runs?check_name=${encodeURIComponent(REPORT_CHECK)}&per_page=10`,
    );
    if (!runs.check_runs.some((c) => c.name === REPORT_CHECK && c.status !== "completed")) return;
    const shown = await publishReport({ gh, workItem, pr, now: nowIso(), gates: { done: true, agentPlanned, ...(agentSkipped ? { agentSkipped: true } : {}), ...(agentPlanned ? { briefingPending: true } : {}) } });
    process.stdout.write(shown.problems.length === 0 ? `PR #${pr} shows its proof
` : `PR #${pr} is missing: ${shown.problems.join("; ")}
`);
  } catch (e) {
    process.stdout.write(`could not judge the PR report again (${e instanceof Error ? e.message : String(e)})
`);
  }
}

/**
 * A held or escalated factory change whose gates just passed (a sandbox repair
 * brought its branch up to date and it was verified again) is cleared here,
 * because no run is waiting to do it. Never fails the gates: a change that
 * cannot be cleared stays as it was and the next verdict tries again.
 */
async function clearAfterGates(commit: string): Promise<void> {
  try {
    const gh = new GitHub({ repo: requireRepo() });
    const prs = await gh.get<{ number: number; state: string; head: { sha: string } }[]>(
      `repos/${gh.repo}/commits/${commit}/pulls?per_page=20`,
    );
    const pr = (Array.isArray(prs) ? prs : []).find((p) => p.state === "open" && p.head.sha === commit);
    if (pr === undefined) return;
    const { clearHeldChange } = await import("./commands/run-lifecycle.js");
    const said = await clearHeldChange({ gh, pr: pr.number, now: () => new Date().toISOString() });
    process.stdout.write(`clear: ${said}\n`);
  } catch (e) {
    process.stdout.write(`clear: skipped (${e instanceof Error ? e.message : String(e)})\n`);
  }
}

/* ------------------------------------------------------------- new commands */

/**
 * factory.yaml, read from the checkout.
 *
 * Every path here must exist in schema/factory.json, which forbids unknown
 * keys. This interface was once written by hand and drifted: thirteen of the
 * paths it read could never be set by a user, so each silently fell back to a
 * hardcoded default — the concurrency limit, the merge-queue mode, the review
 * cadence and the budget's hard stop among them. A test now resolves every
 * `cfg.` path read in this file against the schema.
 */
interface FactoryConfig {
  harness?: string;
  models?: Record<string, string>;
  budget?: {
    monthly_usd?: number;
    monthly_actions_minutes?: number | null;
    shares?: Record<string, number>;
    product_work_hard_stop_pct?: number;
  };
  data?: { media_retention_months?: number };
  limits?: { retry_cap?: number; request_attempts?: number; max_step_usd?: number; step_time_budget_sec?: number; concurrency?: { max_runs?: number } };
  review?: { every_days?: number; run_early_at_runs?: number; skip_below_runs?: number };
  context?: { refresh_days?: number };
  pipelines?: Record<string, { auto_merge?: boolean }>;
  enforcement?: { merge_queue?: "auto" | "native" | "fallback" };
  triggers?: Record<string, boolean>;
  sandbox?: { agent_runtime?: string };
  existing_ci?: { test_check?: string | null };
}

/** Days of history the rollup summarizes. Not configurable; the schema has no field for it. */
const ROLLUP_WINDOW_DAYS = 30;

/** The required checks sync-settings adds. These are the factory's own check names. */
const FACTORY_REQUIRED_CHECKS = ["factory/policy", GATES_CHECK];

/**
 * The runner's own version: the VERSION file the bundle ships beside itself,
 * or the package version with "source" when running unbundled.
 */
function runnerVersion(): string {
  try {
    const here = dirname(fileURLToPath(import.meta.url));
    return readFileSync(join(here, "VERSION"), "utf8").trim();
  } catch {
    return `${VERSION} source`;
  }
}

/**
 * A command the sandbox episode verified, from the frozen manifest.
 *
 * Three answers, kept distinct because they mean different things to a gate:
 * the manifest is missing (setup never finished, so the factory does not know
 * how to run anything here), the manifest records no such command (this repo
 * has none, e.g. no tests), or the command itself.
 */
type SandboxCommand =
  | { readonly kind: "no_manifest" }
  | { readonly kind: "invalid"; readonly errors: readonly string[] }
  | { readonly kind: "none" }
  | { readonly kind: "command"; readonly command: string };

/**
 * Where the commands that judge a pull request are read from: the default
 * branch's copy of the sandbox folder when a workflow fetched one, else the
 * checkout (outside Actions, the checkout is the only copy). The work being
 * judged never supplies its own judge. The closed environment the sandbox
 * start wrote still comes from the checkout: it holds the app's settings, not
 * the command.
 */
function judgeRoot(): string {
  return trustedRoot() ?? process.cwd();
}

/**
 * The checkers declared in the judging copy of the sandbox manifest (the
 * default branch's, see judgeRoot), with the closed environment the sandbox
 * start wrote, so they run like the tests do. Secret values still come only
 * from FACTORY_SANDBOX_ENV.
 */
async function declaredChecks(root: string = judgeRoot()): Promise<{ checks: readonly import("./commands/sandbox.js").StaticCheck[]; env?: Record<string, string> }> {
  const loaded = loadManifest(root);
  const checks = loaded.kind === "ok" ? loaded.manifest.static_checks ?? [] : [];
  if (checks.length === 0) return { checks };
  const { closedEnv } = await import("./commands/sandbox.js");
  const env = closedEnv(process.env["GITHUB_WORKSPACE"] ?? process.cwd());
  return env === null ? { checks } : { checks, env };
}

function sandboxCommand(name: "test" | "build" | "coverage", root: string = judgeRoot()): SandboxCommand {
  const loaded = loadManifest(root);
  if (loaded.kind === "missing") return { kind: "no_manifest" };
  if (loaded.kind === "invalid") return { kind: "invalid", errors: loaded.errors };
  const c = loaded.manifest.commands[name];
  return c === null || c === undefined || c.trim() === "" ? { kind: "none" } : { kind: "command", command: c };
}

/** Just the command, for callers that treat "none" and "unknown" alike. */
function sandboxCommandText(name: "test" | "build" | "coverage", root: string = judgeRoot()): string | null {
  const c = sandboxCommand(name, root);
  return c.kind === "command" ? c.command : null;
}

async function factoryConfig(): Promise<FactoryConfig> {
  const doc = await loadFactory(new DiskLoader(process.cwd()));
  return doc ?? {};
}

/**
 * The factory's one cheap model call, for judging and rewriting text a person
 * will read. There is no mode without it: a step with no key is a factory
 * fault, and the command table stops such a step before it gets here. This
 * check is the same rule for a caller that skipped the table.
 */
async function cheapComplete(): Promise<import("./commands/chief-of-staff.js").Complete> {
  const key = process.env["ANTHROPIC_API_KEY"] ?? "";
  if (key === "") die("the model key (ANTHROPIC_API_KEY) is not set, and this command needs it to judge and shorten the text people read. This step was not given the key, which is a fault in the factory's workflow, not in your repository.");
  return (await import("./commands/chief-of-staff.js")).anthropicComplete(key, modelFor(await factoryConfig(), "judge"));
}

function nowIso(): string {
  return new Date().toISOString();
}

/**
 * The dashboard's health line, from what can be read. The rollup used to
 * write fixed values — including an enforcement the schema does not allow,
 * which failed every rollup — and a guess is worse than a blank.
 */
async function measuredHealth(gh: GitHub, cfg: FactoryConfig): Promise<{
  gardening_schedule_active?: boolean;
  last_review?: string;
  sandbox_profile?: string;
  enforcement?: "branch_protection" | "audit";
}> {
  const out: { gardening_schedule_active?: boolean; last_review?: string; sandbox_profile?: string; enforcement?: "branch_protection" | "audit" } = {};
  out.sandbox_profile = cfg.sandbox?.agent_runtime === "docker-sudo-iptables" ? "docker-sudo-iptables" : "docker";
  try {
    const { FactoryStore } = await import("./lib/store.js");
    const reviews = (await new FactoryStore(gh).data.list("reviews/"))
      .map((p) => /^reviews\/(\d{4})-(\d{2})-(\d{2})\.json$/.exec(p))
      .filter((m): m is RegExpExecArray => m !== null)
      .map((m) => `rev_${m[1]}${m[2]}${m[3]}`)
      .sort();
    const last = reviews.at(-1);
    if (last !== undefined) out.last_review = last;
  } catch {
    /* unreadable: leave it out */
  }
  const { measuredEnforcement } = await import("./lib/enforcement.js");
  const enforcement = await measuredEnforcement(gh, GATES_CHECK);
  if (enforcement !== null) out.enforcement = enforcement;
  try {
    const garden = readFileSync(join(process.env["GITHUB_WORKSPACE"] ?? process.cwd(), ".github/workflows/factory-garden.yml"), "utf8");
    out.gardening_schedule_active = /^\s*schedule:/m.test(garden);
  } catch {
    /* no workflow in this checkout: leave it out */
  }
  return out;
}

/** How many runs are in flight, from the live refs' files, after ending the ones that are not. */
async function runningRuns(gh: GitHub): Promise<number> {
  const { reapStaleRuns } = await import("./commands/run-lifecycle.js");
  try {
    const r = await reapStaleRuns(gh, nowIso());
    for (const x of r.reaped) {
      process.stdout.write(`ended ${x.run}, which stopped without finishing${x.requeued ? `; ${x.work_item} is queued again` : ""}\n`);
    }
  } catch (e) {
    process.stdout.write(`could not check for runs that stopped: ${(e as Error).message}\n`);
  }
  const { FactoryStore } = await import("./lib/store.js");
  const store = new FactoryStore(gh);
  try {
    const live = await store.data.list("live/");
    return live.filter((p) => p.endsWith(".json")).length;
  } catch {
    return 0;
  }
}

function budgetLimits(cfg: FactoryConfig): BudgetLimits {
  return {
    monthlyUsd: cfg.budget?.monthly_usd ?? 0,
    productHardStopPct: cfg.budget?.product_work_hard_stop_pct ?? 110,
    ...(cfg.limits?.max_step_usd === undefined ? {} : { maxStepUsd: cfg.limits.max_step_usd }),
  };
}

/**
 * What dispatch and the rollup see of the budget: what is spent plus what
 * running steps hold, per pipeline, from the one budget record the reserve
 * and settle steps keep (budget.json, schema budget/2).
 */
async function budgetState(cfg: FactoryConfig, gh: GitHub): Promise<BudgetState> {
  const { FactoryStore } = await import("./lib/store.js");
  const store = new FactoryStore(gh);
  const raw = await store.data.readJson<BudgetDoc | { schema?: string }>(BUDGET_PATH);
  const doc = raw !== null && (raw as { schema?: string }).schema === "budget/2" ? rollMonth(raw as BudgetDoc, nowIso()) : null;
  const limits = budgetLimits(cfg);
  const spentUsd: Record<string, number> = {};
  if (doc !== null) {
    for (const [pipeline, usd] of Object.entries(doc.spent_usd)) spentUsd[pipeline] = (spentUsd[pipeline] ?? 0) + usd;
    for (const f of doc.inflight) spentUsd[f.pipeline] = (spentUsd[f.pipeline] ?? 0) + f.agent_ceiling_usd + f.detection_ceiling_usd;
  }
  // A pipeline is paused when nothing is left to give a step: its queued
  // work then waits rather than starting runs the budget would refuse.
  const paused = (["product_work", "gardening", "hardening", "conflict", "definition"] as const).filter(
    (p) => !canStart(doc, limits, p, nowIso()).ok,
  );
  return {
    limitUsd: limits.monthlyUsd,
    limitMinutes: cfg.budget?.monthly_actions_minutes ?? null,
    spentUsd,
    spentMinutes: {},
    productHardStopPct: limits.productHardStopPct,
    paused,
  };
}

/**
 * The chief of staff, when it can run: it needs the factory's own API key, and
 * it is skipped while product work is over its budget, so a stopped factory
 * does not spend on routing what it cannot start.
 */
async function chiefOfStaff(cfg: FactoryConfig, gh: GitHub): Promise<{ router?: import("./commands/routing-run.js").Router }> {
  const key = process.env["ANTHROPIC_API_KEY"];
  if (key === undefined || key === "") {
    // Only a developer's own machine may go without: inside Actions the command table has already stopped a step with no key.
    if (process.env["GITHUB_ACTIONS"] === "true") die("the model key (ANTHROPIC_API_KEY) is not set, so requests cannot be routed. This step was not given the key, which is a fault in the factory's workflow.");
    return {};
  }
  if (pausedPipelines(await budgetState(cfg, gh)).includes("product_work")) return {};
  const { anthropicComplete } = await import("./commands/chief-of-staff.js");
  const model = modelFor(cfg, "chief_of_staff");
  const cap = (text: string | null, n: number): string => (text === null ? "" : text.slice(0, n));
  return {
    router: {
      complete: anthropicComplete(key, model),
      model,
      context: async () => {
        // The same loader every pipeline reads: the agent's picture, with the owners' corrections on top.
        const ref = await gh.defaultBranch();
        const { loadContext } = await import("./lib/picture.js");
        const { FactoryStore } = await import("./lib/store.js");
        const store = new FactoryStore(gh);
        const ctx = await loadContext({
          data: (p) => store.data.read(p),
          repo: () => null,
        }, nowIso());
        const owners = async (name: string): Promise<string | null> => gh.fileAtRef(`.factory/definition/context/${name}.md`, ref).catch(ifBroken("the owners' notes on the product", null, "The note is left out."));
        const note = async (name: string): Promise<string> => {
          const person = await owners(name);
          const a = ctx.notes[name] ?? "";
          return a === "" ? (person ?? "") : person === null || person.trim() === "" ? a : `${a}\n\n${person}`;
        };
        const [featureMap, history] = await Promise.all([note("feature-map"), note("history")]);
        const h = history;
        return { featureMap: cap(featureMap, 6000), history: h.length > 3000 ? h.slice(-3000) : h };
      },
      charge: async (usd, chargeKey) => {
        const { chargeStep } = await import("./commands/budget-store.js");
        const key = `${process.env["GITHUB_RUN_ID"] ?? "0"}-${process.env["GITHUB_RUN_ATTEMPT"] ?? "1"}-${chargeKey}`;
        await chargeStep(gh, { key, agentUsd: usd, detectionUsd: 0, pipeline: "product_work", model, now: nowIso() });
      },
    },
  };
}

/**
 * Which failed workflow intake will accept, or nothing when the default branch cannot be read.
 *
 * The workflow name is `existing_ci.test_check` when that is set, otherwise `ci`.
 * Failing closed (no watch) means a workflow_run is not turned into a request.
 *
 * @param gh - the repository client
 * @param cfg - the factory config from the trusted definition
 */
async function ciWatch(
  gh: GitHub,
  cfg: FactoryConfig,
): Promise<{ ci: { workflow: string; defaultBranch: string } } | Record<string, never>> {
  try {
    const { ciWorkflowName } = await import("./commands/intake-run.js");
    return { ci: { workflow: ciWorkflowName(cfg.existing_ci?.test_check), defaultBranch: await gh.defaultBranch() } };
  } catch {
    return {};
  }
}

async function intakeCommand(args: Args): Promise<number> {
  const cfg = await factoryConfig();
  const gh = new GitHub({ repo: requireRepo() });
  const eventName =
    typeof args["event-name"] === "string" ? args["event-name"] : process.env["GITHUB_EVENT_NAME"] ?? "";
  const eventPath =
    typeof args["event"] === "string" ? args["event"] : process.env["GITHUB_EVENT_PATH"] ?? "";
  if (eventName === "" || eventPath === "") {
    die("no event to read: pass --event-name and --event, or run inside Actions");
  }

  const triggers = cfg.triggers ?? {};
  // The record job fixes the event's time and hands it to the process job
  // with --at, so both name the event the same id and it is one event, not
  // two (fix 4).
  const at = typeof args["at"] === "string" && !Number.isNaN(Date.parse(args["at"])) ? args["at"] : nowIso();
  const intakeOpts = {
    gh,
    eventName,
    eventPath,
    now: at,
    policy: await loadPolicy(new DiskLoader(process.cwd())),
    triggers: {
      issues: triggers["issues"] !== false,
      comments: triggers["comments"] !== false,
      ci_failure_on_main: triggers["ci_failure_on_main"] !== false,
      dashboard_dispatch: triggers["dashboard_dispatch"] !== false,
    },
    maxRuns: cfg.limits?.concurrency?.max_runs ?? 5,
    runningRuns: await runningRuns(gh),
    pausedPipelines: pausedPipelines(await budgetState(cfg, gh)),
    // Recording an event dispatches nothing, so it need not stop for this.
    ...(args["record-only"] === true ? {} : { setupFinished: await gh.setupFinished() }),
    ...(args["plan"] === true ? { plan: true } : {}),
    ...(await chiefOfStaff(cfg, gh)),
    ...(await ciWatch(gh, cfg)),
  };

  if (args["record-only"] === true) {
    const recorded = await recordIntakeCommand(intakeOpts);
    setOutput("at", at);
    process.stdout.write(`recorded event ${recorded.event ?? "(none: not a request)"}\n`);
    await reportApiCalls(gh, nowIso(), (t) => process.stdout.write(t));
    return 0;
  }
  const report = await runIntakeCommand(intakeOpts);
  for (const d of report.result.decisions) {
    process.stdout.write(`${d.event.kind}: ${d.outcome} — ${d.reason}\n`);
  }
  process.stdout.write(
    `${report.result.processed} event(s) processed; dispatched ${report.dispatched.length}: ${report.decision.reason}\n`,
  );
  setOutput("dispatched", report.dispatched.join(","));
  await reportApiCalls(gh, nowIso(), (t) => process.stdout.write(t));
  return 0;
}

async function runCommand(second: string | undefined, args: Args, third?: string): Promise<number> {
  if (second === "plan") {
    // `bsf run plan WORK_ITEM --attempt N`, which is how factory-run calls it:
    // the pipeline comes from the work item, because the item is what knows
    // whether it is product work, gardening or hardening. `--pipeline` alone
    // still works for planning without one, as the tests and the dashboard do.
    //
    // This and the workflow were written separately and never run together:
    // the workflow passed a work item and read four outputs the command did
    // not set, and the command required a flag the workflow did not pass, so
    // factory-run's first step would have died on a usage error.
    const workItemId = third;
    let pipeline = typeof args["pipeline"] === "string" ? args["pipeline"] : undefined;
    let hasSpec = true;
    // Fix 7 + Spec Change 1: what the item already knows — and whether a kind
    // was already chosen — decides which steps run and in what order.
    let skipTriage = false;
    let requestKind: string | undefined;
    let hasTriageReason = false;
    // Talked through and agreed: the agreed summary is the decision triage
    // would have made.
    let talked = false;
    if (typeof workItemId === "string") {
      const { FactoryStore, workItemPath } = await import("./lib/store.js");
      const store = new FactoryStore(new GitHub({ repo: requireRepo() }));
      const item = await store.get<{
        pipeline: string;
        request_kind?: string;
        spec?: unknown;
        triage_reason?: unknown;
      }>(workItemPath(workItemId), "work-item");
      if (item === null && pipeline === undefined) die(`${workItemId} is not on the data ref`);
      if (item !== null) {
        if (pipeline === undefined) {
          pipeline = item.pipeline;
          hasSpec = item.spec !== null && item.spec !== undefined;
        }
        requestKind = item.request_kind;
        hasTriageReason = typeof item.triage_reason === "string";
        // Triage already ran and a spec exists: a reply or an approval does
        // not need the item read again (about 3 billable minutes each time).
        const spec = item.spec;
        skipTriage =
          hasTriageReason &&
          spec !== null && typeof spec === "object" && Object.keys(spec).length > 0;
        const { readBrainstorm, conversationSettled } = await import("./commands/brainstorm.js");
        talked = conversationSettled("queued", await readBrainstorm(new GitHub({ repo: requireRepo() }), workItemId).catch(ifBroken("the conversation about the request", null, "The request is not treated as already talked through.")));
      }
    }
    // A conflict rebuild: the same change, rebuilt on the current main by the
    // builder and verified. The intent and spec are the item's already.
    if (args["reason"] === "conflict") pipeline = "conflict";
    if (pipeline === undefined) die("usage: bsf run plan WORK_ITEM [--attempt N] | --pipeline P");
    const attempt = typeof args["attempt"] === "string" ? Number(args["attempt"]) : 1;
    const cfg: FactoryConfig = await factoryConfig();
    const plan = planRun({
      pipeline: pipeline as Parameters<typeof planRun>[0]["pipeline"],
      attempt: Number.isInteger(attempt) && attempt > 0 ? attempt : 1,
      maxAttempts: cfg.limits?.retry_cap ?? limit("retry_cap"),
      ...(args["revision"] === true ? { revision: true } : {}),
    });

    // A retry repeats only the build, because the spec is already on the
    // item. When it is not — the spec step itself is what failed — the retry
    // has to start where the last attempt stopped, or the builder runs with
    // no plan at all, which is what happened on attempts 2 and 3 on ts-webapp.
    let roles = plan.roles;
    if (!hasSpec && plan.attempt > 1 && !plan.escalate) {
      const first = planRun({ pipeline: pipeline as Parameters<typeof planRun>[0]["pipeline"], attempt: 1, maxAttempts: cfg.limits?.retry_cap ?? limit("retry_cap") });
      if (first.roles.includes("spec")) roles = first.roles;
    }

    // gh-aw's protected-file policy for this pipeline's safe outputs.
    let protectedFilesPolicy = "request-review";
    try {
      const policy = await loadPolicy(new DiskLoader(process.cwd()));
      protectedFilesPolicy = policy.protected_files?.policy ?? protectedFilesPolicy;
    } catch {
      /* no policy in this checkout: keep the safe default */
    }

    // The budget: a run with nothing left to give its steps waits
    // in the queue instead of starting and being refused halfway. Dispatch
    // applies the same rule, so a waiting item is not dispatched again until
    // the budget allows it.
    let budgetWait = false;
    if (!plan.escalate && roles.length > 0 && typeof workItemId === "string") {
      const { FactoryStore } = await import("./lib/store.js");
      // No budget record is a fresh budget. One that is there and cannot be read is not: the step stops
      // with the error rather than starting with no limit to check against.
      const raw = await new FactoryStore(new GitHub({ repo: requireRepo() })).data.readJson<BudgetDoc>(BUDGET_PATH);
      const doc = raw !== null && raw.schema === "budget/2" ? raw : null;
      const check = canStart(doc, budgetLimits(cfg), pipeline, nowIso());
      if (!check.ok) {
        budgetWait = true;
        process.stdout.write(`waiting for budget: ${check.reason}\n`);
        summary(`### Waiting for budget\n\nThis run did not start: ${check.reason}. The item stays queued and starts when the budget allows (next month, or when the monthly budget is raised on the dashboard's Factory page).\n`);
      }
    }
    setOutput("budget_wait", String(budgetWait));
    // The base already failing is not the change's fault, and building on it
    // fails every attempt the same way. Say so before any model is paid.
    // Cleanup and hardening are the exception: they exist to bring the code
    // under a guardrail it breaks, and that break is often what makes the
    // base red. Holding them would hold the only change that can fix it.
    let baseRed = false;
    if (pipeline !== "gardening" && pipeline !== "hardening" && !plan.escalate && !budgetWait && plan.attempt === 1 && roles.includes("builder") && typeof workItemId === "string" && args["reason"] !== "conflict") {
      const { FactoryStore, workItemPath } = await import("./lib/store.js");
      const gh = new GitHub({ repo: requireRepo() });
      const current = await new FactoryStore(gh).get<{ build_anyway?: boolean }>(workItemPath(workItemId), "work-item").catch(ifBroken("the request's record", null, "The check that the base is red is skipped."));
      if (current !== null && current.build_anyway !== true) {
        const { readBase, baseRedWords } = await import("./commands/base-check.js");
        const base = await readBase(gh);
        if (base.state === "red") {
          baseRed = true;
          const words = baseRedWords(base.failing);
          const { setBlocked } = await import("./commands/blocked.js");
          await setBlocked(gh, workItemId, { kind: "base_red", ...words, ref: base.failing[0]?.url ?? null }, nowIso()).catch(() => false);
          process.stdout.write(`base is red: ${words.reason}
`);
          summary(`### Held: the base is failing

${words.reason}. ${words.action}.
`);
        } else if (base.state === "none") {
          process.stdout.write("no baseline checks are reported on the base branch, so the base is not judged\n");
        }
      }
    }
    setOutput("base_red", String(baseRed));

    // Closing the issue is how a person stops a request, and every run starts
    // here, whatever dispatched it (intake, a retry, a conflict rebuild). So
    // the issue itself is read: a closed one stops the work before any model
    // is paid, even when the close was never recorded.
    let closed = false;
    if (!plan.escalate && typeof workItemId === "string") {
      const { FactoryStore, workItemPath } = await import("./lib/store.js");
      const gh = new GitHub({ repo: requireRepo() });
      const current = await new FactoryStore(gh)
        .get<{ source?: { kind?: string; ref?: string | null } }>(workItemPath(workItemId), "work-item")
        .catch(ifBroken("the request's record", null, "The issue is not told."));
      const issue = Number(/^#(\d+)$/.exec(current?.source?.ref ?? "")?.[1] ?? NaN);
      if (Number.isFinite(issue)) {
        const now = await gh
          .get<{ state?: string; closed_by?: { login?: string } | null }>(`repos/${gh.repo}/issues/${issue}`)
          .catch(ifBroken("the issue's state", null, "The issue is not told."));
        if (now?.state === "closed") {
          closed = true;
          const { stopRequest } = await import("./commands/stop.js");
          const self = Number(process.env["GITHUB_RUN_ID"] ?? "");
          await stopRequest({
            gh, workItem: workItemId, issue, why: "closed", actor: now.closed_by?.login ?? "someone", now: nowIso(),
            ...(Number.isFinite(self) && self > 0 ? { keepRun: self } : {}),
          }).catch((e: unknown) => process.stderr.write(`could not stop ${workItemId}: ${e instanceof Error ? e.message : String(e)}\n`));
          process.stdout.write(`issue #${issue} is closed, so this work stops here\n`);
          summary(`### Stopped: the issue is closed\n\nIssue #${issue} was closed, which is how a person stops a request. Nothing ran. Reopen the issue to start it again.\n`);
        }
      }
    }

    process.stdout.write(`${plan.reason}\nroles: ${roles.join(" -> ") || "(none)"}\n`);
    setOutput("pipeline", pipeline);
    setOutput("roles", roles.join(","));

    // A request that was talked through goes to the spec (a bug is reproduced
    // first). Work nobody was asked about, such as a failed build on main,
    // still starts at triage.
    const runsTriage = roles.includes("triage") && !skipTriage && !talked;
    const needsReproduce = requestKind === "bug" && roles.includes("triage") && !skipTriage && !hasTriageReason;

    setOutput("needs_triage", String(runsTriage));
    setOutput("skip_triage", String(skipTriage || talked));
    setOutput("needs_reproduce", String(needsReproduce));
    setOutput("needs_hardener", String(roles.includes("hardener")));
    setOutput("needs_spec", String(roles.includes("spec")));
    setOutput("protected_files_policy", protectedFilesPolicy);
    setOutput("proceed", String(!plan.escalate && !budgetWait && !baseRed && !closed));
    setOutput("escalate", String(plan.escalate));
    setOutput("attempt", String(plan.attempt));
    {
      const loadedM = loadManifest(process.cwd());
      setOutput("host_access", String(loadedM.kind === "ok" && servesOnHost(loadedM.manifest, trustedRoot() ?? process.cwd())));
    }
    const firstStep =
      needsReproduce && !runsTriage
        ? "triage"
        : talked && !runsTriage && roles.includes("spec")
          ? "spec"
          : roles[0] === "verifier"
            ? "verifier"
            : (roles[0] ?? "builder");
    setOutput("first_step", firstStep);
    // The plan, on the run's own page: which roles run, which are skipped
    // and why, so a person reading the Actions run knows what to expect.
    const summaryPath = process.env["GITHUB_STEP_SUMMARY"];
    if (summaryPath !== undefined) {
      const { appendFileSync } = await import("node:fs");
      const steps = [
        runsTriage ? (needsReproduce ? "triage (decision only), then reproduce the bug" : "triage (decision only)") : null,
        needsReproduce && !runsTriage ? "reproduce the bug" : null,
        ...roles.filter((r) => r !== "triage"),
      ].filter((s): s is string => s !== null);
      appendFileSync(
        summaryPath,
        [
          `### Plan for ${workItemId}`,
          "",
          `**Pipeline:** ${pipeline}${plan.escalate ? " (escalated to a person)" : budgetWait ? " (waiting for budget)" : ""}`,
          "",
          `**Steps:** ${steps.length === 0 ? "none" : steps.join(" → ")}`,
          "",
          `**Why:** ${plan.reason}`,
          "",
        ].join("\n"),
      );
    }
    // Escalation is an outcome, not a crash: the jobs downstream read
    // `proceed`, and failing this job would bury the reason under red.
    return 0;
  }

  if (second === "drop") {
    // `bsf run drop --items ID[,ID...] --why TEXT [--close-issue]`: an owner takes work back.
    const items = typeof args["items"] === "string" ? args["items"].split(/[\s,]+/).filter((x) => x !== "") : [];
    const why = typeof args["why"] === "string" && args["why"].trim() !== "" ? args["why"].trim() : "no reason given";
    if (items.length === 0) die("usage: bsf run drop --items ID[,ID...] --why TEXT");
    const { dropItems } = await import("./commands/run-lifecycle.js");
    const { cancelPendingRuns, sayStopped } = await import("./commands/stop.js");
    const { FactoryStore } = await import("./lib/store.js");
    const gh = new GitHub({ repo: requireRepo() });
    // Where each item came from, read before the drop rewrites it.
    const issues = new Map<string, number>();
    for (const id of items) {
      const doc = await new FactoryStore(gh).data.readJson<{ source?: { ref?: string | null } }>(`work-items/${id}.json`).catch(ifBroken("a request's record", null, "Its issue is not told it was dropped."));
      const n = /^#(\d+)$/.exec(doc?.source?.ref ?? "")?.[1];
      if (n !== undefined) issues.set(id, Number(n));
    }
    const r = await dropItems({ gh, ids: items, why, now: nowIso() });
    // The same stop a reply or a closed issue makes: a run still waiting to
    // start is cancelled too, and the request's issue hears it in words.
    const self = Number(process.env["GITHUB_RUN_ID"] ?? "");
    const cancelledRuns = [...r.cancelledRuns];
    for (const id of r.dropped) {
      cancelledRuns.push(...(await cancelPendingRuns(gh, id, [...cancelledRuns, ...(Number.isFinite(self) && self > 0 ? [self] : [])])));
      const issue = issues.get(id);
      // Dropping the work is not closing the request: the issue stays open unless asked.
      const closeIssue = args["close-issue"] === true || args["close-issue"] === "true";
      if (issue !== undefined) await sayStopped(gh, issue, "dropped", why === "no reason given" ? undefined : `Why: ${why}`, closeIssue);
    }
    process.stdout.write(
      `dropped ${r.dropped.length}: ${r.dropped.join(", ") || "none"}\n` +
        r.skipped.map((s) => `skipped ${s.work_item}: ${s.why}\n`).join("") +
        (cancelledRuns.length > 0 ? `cancelled run(s) ${cancelledRuns.join(", ")}\n` : "") +
        (r.closedPrs.length > 0 ? `closed PR(s) ${r.closedPrs.map((n) => `#${n}`).join(", ")}\n` : ""),
    );
    return 0;
  }

  if (second === "closed") {
    // `bsf run closed --pr N --merged true|false`: a factory PR closed, so
    // its work item is done. Then anything that waited on it may go.
    const pr = Number(args["pr"]);
    if (!Number.isInteger(pr) || pr <= 0) die("usage: bsf run closed --pr N --merged true|false");
    const merged = args["merged"] === "true" || args["merged"] === true;
    const gh = new GitHub({ repo: requireRepo() });
    const { prClosed } = await import("./commands/run-lifecycle.js");
    const now = nowIso();
    const r = await prClosed({ gh, pr, merged, now });
    process.stdout.write(
      r.workItem === null
        ? `PR #${pr} is not a factory work item's; nothing to record\n`
        : `PR #${pr} ${merged ? "merged" : "closed"}: ${r.workItem} is ${r.status}` +
            (r.runsUpdated.length > 0 ? `; run(s) ${r.runsUpdated.join(", ")} updated` : "") + "\n",
    );
    const { FactoryStore } = await import("./lib/store.js");
    const { sweepReports } = await import("./commands/sandbox-reports.js");
    const store = new FactoryStore(gh);
    const sweep = await sweepReports({ gh, store, ledger: await store.ledger(now), now, fits: async () => amendmentFits(gh, await factoryConfig()) });
    process.stdout.write(`${sweep.why}\n`);
    // The dashboard reads the index the rollup rebuilds. Without this it was rebuilt only when a run ended and on
    // a timer, so a merge showed as "0 merged" until the next one. The rollup workflow serialises itself.
    if (r.workItem !== null) {
      await gh.dispatchWorkflow("factory-rollup.yml", undefined, {}).then(
        () => process.stdout.write("asked the rollup to rebuild the index, so the dashboard shows this merge\n"),
        (e: unknown) => process.stdout.write(`could not ask the rollup to rebuild the index (${e instanceof Error ? e.message.split("\n")[0] : String(e)}); the next one will\n`),
      );
    }
    return 0;
  }

  if (second === "record-incomplete") {
    // `bsf run record-incomplete --step ROLE [--from FILE ...]`: a role's
    // post-step. If the agent reported that it could not finish, keep its
    // words, so the stop message says what it said and not "Failing checks".
    // Never fails the job: a missing file means it reported nothing.
    const step = typeof args["step"] === "string" ? args["step"] : "";
    if (step === "") die("usage: bsf run record-incomplete --step ROLE [--from FILE]");
    const { incompleteFrom, nothingFrom, recordStepRejection, recordBudgetStop, forgetBudgetStop } = await import("./commands/run-lifecycle.js");
    // A step the proxy stopped at its cap comes first: whatever the agent
    // reported on the way out, it did not finish.
    const { readBudgetStop, budgetReason, BUDGET_REMEDY } = await import("./lib/budget-stop.js");
    const stop = readBudgetStop();
    const runId = process.env["GITHUB_RUN_ID"] ?? "";
    if (stop !== null) {
      const why = budgetReason(step, stop);
      process.stdout.write(`::warning::${why}\n`);
      summary(`### Stopped on budget\n\n${why}. ${BUDGET_REMEDY}.\n`);
      await recordBudgetStop(new GitHub({ repo: requireRepo() }), runId, step, stop, nowIso()).catch((e: unknown) =>
        process.stdout.write(`could not record it (${e instanceof Error ? e.message : String(e)})\n`),
      );
      return 0;
    }
    if (Number(process.env["GITHUB_RUN_ATTEMPT"] ?? "1") > 1) {
      await forgetBudgetStop(new GitHub({ repo: requireRepo() }), runId, step).catch(() => undefined);
    }
    const candidates = [
      typeof args["from"] === "string" ? args["from"] : "",
      process.env["GH_AW_SAFE_OUTPUTS"] ?? "",
      "/tmp/gh-aw/safeoutputs.jsonl",
      join(process.env["RUNNER_TEMP"] ?? "/tmp", "gh-aw", "safeoutputs", "outputs.jsonl"),
    ].filter((f) => f !== "" && existsSync(f));
    const said = candidates.map((f) => incompleteFrom(readFileSync(f, "utf8"))).find((x) => x !== null) ?? null;
    if (said === null) {
      // The builder's `noop` is its answer that there is nothing to change.
      const nothing = step === "builder" ? (candidates.map((f) => nothingFrom(readFileSync(f, "utf8"))).find((x) => x !== null) ?? null) : null;
      if (nothing === null) {
        process.stdout.write(`the ${step} agent reported nothing it could not do\n`);
        return 0;
      }
      process.stdout.write(`the ${step} agent found nothing to change: ${nothing}\n`);
      await recordStepRejection(new GitHub({ repo: requireRepo() }), process.env["GITHUB_RUN_ID"] ?? "", step, nothing, nowIso(), "nothing").catch((e: unknown) =>
        process.stdout.write(`could not record it (${e instanceof Error ? e.message : String(e)})\n`),
      );
      return 0;
    }
    process.stdout.write(`the ${step} agent could not finish: ${said}\n`);
    await recordStepRejection(new GitHub({ repo: requireRepo() }), process.env["GITHUB_RUN_ID"] ?? "", step, said, nowIso(), "incomplete").catch((e: unknown) =>
      process.stdout.write(`could not record it (${e instanceof Error ? e.message : String(e)})\n`),
    );
    return 0;
  }

  if (second === "fail-step") {
    // `bsf run fail-step ITEM --step triage`: a role's job failed. Carry on if
    // its agent in fact finished; otherwise queue the item again.
    if (third === undefined || typeof args["step"] !== "string") die("usage: bsf run fail-step WORK_ITEM --step triage");
    const { failStep } = await import("./commands/run-lifecycle.js");
    const gh = new GitHub({ repo: requireRepo() });
    // The explainer's one cheap model call. There is no facts-only mode: a step with no key stops.
    const complete = await cheapComplete();
    const r = await failStep({ gh, workItem: third, step: args["step"], runId: process.env["GITHUB_RUN_ID"] ?? "", now: new Date().toISOString(), complete });
    process.stdout.write(`${r.action}: ${r.reason}\n`);
    setOutput("recovered", String(r.recovered));
    return 0;
  }

  if (second === "status") {
    // `bsf run status WORK_ITEM`: proceed=true while the item is still the run's.
    if (third === undefined) die("usage: bsf run status WORK_ITEM");
    const { itemStatus, advanceLiveForItem, setLiveStepForItem } = await import("./commands/run-lifecycle.js");
    const { FactoryStore, workItemPath } = await import("./lib/store.js");
    const gh = new GitHub({ repo: requireRepo() });
    await advanceLiveForItem(gh, third).catch(() => undefined);
    const status = await itemStatus(gh, third);
    process.stdout.write(`${third} is ${status}\n`);
    // --ran STEP: the run goes past a step only if that step's agent ran.
    const step = typeof args["ran"] === "string" ? args["ran"] : "";
    let proven = true;
    if (step !== "" && status === "running") {
      const { requireAgent } = await import("./commands/run-lifecycle.js");
      proven = await requireAgent({ gh, runId: process.env["GITHUB_RUN_ID"] ?? "", step, now: nowIso() });
      if (!proven) process.stdout.write(`the ${step} agent did not run or did not finish; the run goes no further\n`);
    }
    setOutput("status", status);
    setOutput("proceed", String(status === "running" && proven));

    // Keep live/<runId>.json pointing at the stage this run is entering next.
    if (status === "running" && proven) {
      const item = await new FactoryStore(gh)
        .get<{ request_kind?: string; triage_reason?: unknown }>(workItemPath(third), "work-item")
        .catch(ifBroken("the request's record", null, "The next stage is chosen as if it were not a bug."));
      const nextStage = step === "spec" ? "builder" : item?.request_kind === "bug" && typeof item.triage_reason !== "string" ? "triage" : "spec";
      await setLiveStepForItem(gh, third, nextStage).catch(() => undefined);
    }
    return 0;
  }

  if (second === "announce") {
    // `bsf run announce WORK_ITEM`: the safety net that makes sure a run which
    // ended without a PR still said something to whoever asked for it.
    if (third === undefined) die("usage: bsf run announce WORK_ITEM");
    const { announceTerminalState } = await import("./commands/run-lifecycle.js");
    process.stdout.write(`${await announceTerminalState(new GitHub({ repo: requireRepo() }), third)}\n`);
    return 0;
  }

  if (second === "resume") {
    // `bsf run resume WORK_ITEM --attempt N [--reason R]`: factory-run's answer
    // to being started on an item that is already waiting in review. That is
    // what Retry means on a draft whose verification failed, and starting it
    // at attempt 1 was a silent no-op. A retry of a reviewed change is the
    // next attempt, on the same PR, with what failed handed to the builder.
    if (third === undefined) die("usage: bsf run resume WORK_ITEM [--attempt N] [--reason R]");
    const attempt = typeof args["attempt"] === "string" ? Number(args["attempt"]) : 1;
    if (attempt !== 1 || args["reason"] === "conflict") {
      setOutput("handed_on", "false");
      return 0;
    }
    const gh = new GitHub({ repo: requireRepo() });
    const { itemStatus, retryReviewedItem } = await import("./commands/run-lifecycle.js");
    const status = await readOrSay(`the state of ${third}`, () => itemStatus(gh, third), "", "It is not handed on.");
    if (status !== "in_review") {
      setOutput("handed_on", "false");
      return 0;
    }
    const cfg: FactoryConfig = await factoryConfig();
    const r = await retryReviewedItem({ gh, workItem: third, maxAttempts: cfg.limits?.retry_cap ?? limit("retry_cap"), now: nowIso });
    process.stdout.write(`${r.kind}: ${r.reason}\n`);
    summary(`### Retry of ${third}\n\n${r.kind === "retried" ? `Started attempt ${String(r.attempt)}: ` : r.kind === "reverified" ? "Verifying again: " : "Nothing to retry: "}${r.reason}.\n`);
    // Whatever it concluded, this run has nothing more to do: it was a retry
    // of a change that already has its PR, not a new build.
    setOutput("handed_on", String(r.kind !== "not_reviewed"));
    return 0;
  }

  if (second === "start") {
    // `bsf run start WORK_ITEM --attempt N [--escalate true] [--first-step ROLE]`
    if (third === undefined) die("usage: bsf run start WORK_ITEM [--attempt N] [--escalate true]");
    const { startRun } = await import("./commands/run-lifecycle.js");
    const attempt = typeof args["attempt"] === "string" ? Number(args["attempt"]) : 1;
    const r = await startRun({
      gh: new GitHub({ repo: requireRepo() }),
      workItem: third,
      attempt: Number.isInteger(attempt) && attempt > 0 ? attempt : 1,
      escalate: args["escalate"] === "true" || args["escalate"] === true,
      firstStep: typeof args["first-step"] === "string" ? args["first-step"] : "builder",
      now: nowIso(),
      ...(typeof args["reason"] === "string" && args["reason"] !== "" ? { reason: args["reason"] } : {}),
      ...(Number(args["pr"]) > 0 ? { pr: Number(args["pr"]) } : {}),
      ...(Number(process.env["GITHUB_RUN_ID"]) > 0 ? { actionsRun: Number(process.env["GITHUB_RUN_ID"]) } : {}),
    });
    process.stdout.write(r.runId === "" ? `${r.reason}\n` : `${third} is ${r.status}; run ${r.runId}\n`);
    setOutput("run_id", r.runId);
    return 0;
  }

  if (second === "phase") {
    // `bsf run phase NAME --run ID | --work-item WI [--until T] [--next WORDS]`:
    // a workflow names the moment the run is in (waiting_on_person, paused, ...).
    const { PHASES, isPhaseName, setPhase } = await import("./commands/phase.js");
    if (third === undefined || !isPhaseName(third)) die(`usage: bsf run phase NAME --run RUN_ID | --work-item WI_ID [--until TIME] [--next WORDS]; NAME is one of ${PHASES.join(", ")}`);
    const gh = new GitHub({ repo: requireRepo() });
    let runId = typeof args["run"] === "string" ? args["run"] : "";
    if (runId === "" && typeof args["work-item"] === "string") {
      const { FactoryStore, workItemPath } = await import("./lib/store.js");
      runId = (await new FactoryStore(gh).get<{ runs?: string[] }>(workItemPath(args["work-item"]), "work-item"))?.runs?.at(-1) ?? "";
    }
    if (runId === "") die("bsf run phase needs --run RUN_ID, or --work-item WI_ID that has a run");
    const changed = await setPhase(gh, runId, third, {
      ...(typeof args["until"] === "string" ? { until: args["until"] } : {}),
      ...(typeof args["next"] === "string" ? { next: args["next"] } : {}),
    });
    process.stdout.write(changed ? `${runId} is ${third}\n` : `${runId} already ${third}, or has no live record\n`);
    return 0;
  }

  if (second === "decide") {
    // `bsf run decide PR`: the gates for PR have finished (factory-gates calls
    // this), so finish the run that handed off to them: clear, retry or
    // escalate. Nothing parked for the PR means nothing to do (fix 6).
    const prNumber = Number(third);
    if (!Number.isInteger(prNumber) || prNumber <= 0) die("usage: bsf run decide PR_NUMBER");
    const { finishRun } = await import("./commands/run-lifecycle.js");
    const { FactoryStore } = await import("./lib/store.js");
    type Handoff = import("./commands/run-lifecycle.js").Handoff;
    const gh = new GitHub({ repo: requireRepo() });
    const store = new FactoryStore(gh);
    await store.data.pin();
    const parked = (await store.data.list("handoff/")).filter((p: string) => p.endsWith(".json"));
    let handoff: Handoff | null = null;
    for (const path of parked) {
      const h = await store.data.readJson<Handoff>(path);
      if (h !== null && h.pr === prNumber) handoff = h;
    }
    if (handoff === null) {
      process.stdout.write(`nothing is waiting on the gates for PR #${prNumber}\n`);
      setOutput("next", "none");
      return 0;
    }
    store.data.unpin();
    const cfg: FactoryConfig = await factoryConfig();
    const { withRetries, reportStall, errorLine } = await import("./commands/stall.js");
    const waiting = handoff;
    let r: Awaited<ReturnType<typeof finishRun>>;
    try {
      // Every write finishRun makes is idempotent, so a moved ref or a
      // passing GitHub fault is simply tried again.
      r = await withRetries(() =>
        finishRun({
          gh,
          workItem: waiting.work_item,
          runId: waiting.run,
          attempt: waiting.attempt,
          maxAttempts: cfg.limits?.retry_cap ?? limit("retry_cap"),
          requestAttempts: cfg.limits?.request_attempts ?? limit("request_attempts"),
          pr: waiting.pr,
          buildResult: waiting.build_result,
          now: nowIso,
          // One look: the gates have just reported, or this was called too early.
          waitMs: 0,
          pollMs: 60_000,
          // The verifier was charged under this workflow's run, so its step and
          // cost belong in the run record this call finishes.
          ...(process.env["GITHUB_RUN_ID"] !== undefined && process.env["GITHUB_RUN_ID"] !== "" ? { gatesRun: process.env["GITHUB_RUN_ID"] } : {}),
        }),
      );
    } catch (e) {
      // A crash here once ended a run silently after the verifier's verdict.
      // The handoff stays parked, so the scheduled sweep acts on it again;
      // the PR says what broke and what happens next.
      await reportStall(
        gh,
        waiting.pr,
        "decide",
        errorLine(e),
        "the handoff is still parked, so the factory's scheduled sweep will act on this verdict again. Comment `/retry` to try now.",
      );
      throw e;
    }
    process.stdout.write(`${r.next}: ${r.reason}${r.pr === null ? "" : ` (PR #${r.pr})`}\n`);
    setOutput("next", r.next);
    // The PR shows the verifier's evidence and verdict as soon as it has
    // judged, pass or fail. Only the builder run used to write the PR body, so
    // a rejection arrived with none of the proof the verifier had captured.
    if (r.pr !== null && r.next !== "stood_down" && r.next !== "awaiting_gates") {
      try {
        const { publishReport } = await import("./commands/pr-report.js");
        const shown = await publishReport({ gh, workItem: handoff.work_item, pr: r.pr, now: nowIso() });
        process.stdout.write(shown.problems.length === 0 ? `PR #${r.pr} shows its proof\n` : `PR #${r.pr} is missing: ${shown.problems.join("; ")}\n`);
      } catch (e) {
        process.stdout.write(`could not update the PR with the verifier's evidence (${e instanceof Error ? e.message : String(e)})\n`);
      }
    }
    await reportApiCalls(gh, nowIso(), (t) => process.stdout.write(t));
    return 0;
  }

  if (second === "after-gates" && third !== undefined && args["static"] === undefined) {
    // `bsf run after-gates WORK_ITEM --run-id R --attempt N [--pr N] [--build-result R] [--wait-min M]`
    const { finishRun, provenBuildResult } = await import("./commands/run-lifecycle.js");
    const runIdArg = args["run-id"];
    if (typeof runIdArg !== "string" || runIdArg === "") die("usage: bsf run after-gates WORK_ITEM --run-id R ...");
    const cfg: FactoryConfig = await factoryConfig();
    const attempt = typeof args["attempt"] === "string" ? Number(args["attempt"]) : 1;
    const pr = typeof args["pr"] === "string" ? Number(args["pr"]) : 0;
    // 0 hands the run to the gates' own workflow instead of waiting here (fix 6).
    const waitMin = typeof args["wait-min"] === "string" ? Number(args["wait-min"]) : 0;
    // The roles' StepReports, downloaded from this run's artifacts.
    const steps: import("./commands/run-lifecycle.js").StepReportDoc[] = [];
    const stepsDir = typeof args["steps-dir"] === "string" ? args["steps-dir"] : undefined;
    if (stepsDir !== undefined && existsSync(stepsDir)) {
      const walk = (d: string): string[] =>
        readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(join(d, e.name)) : e.name.endsWith(".json") ? [join(d, e.name)] : []));
      for (const f of walk(stepsDir)) {
        try {
          steps.push(JSON.parse(readFileSync(f, "utf8")) as import("./commands/run-lifecycle.js").StepReportDoc);
        } catch {
          process.stdout.write(`  ${f} is not a StepReport; left out\n`);
        }
      }
    }
    const r = await finishRun({
      gh: new GitHub({ repo: requireRepo() }),
      workItem: third,
      steps,
      runId: runIdArg,
      attempt: Number.isInteger(attempt) && attempt > 0 ? attempt : 1,
      maxAttempts: cfg.limits?.retry_cap ?? limit("retry_cap"),
      requestAttempts: cfg.limits?.request_attempts ?? limit("request_attempts"),
      pr: Number.isInteger(pr) && pr > 0 ? pr : null,
      buildResult: await provenBuildResult({
        gh: new GitHub({ repo: requireRepo() }),
        runId: process.env["GITHUB_RUN_ID"] ?? "",
        claimed: typeof args["build-result"] === "string" ? args["build-result"] : "",
        now: nowIso(),
      }),
      now: nowIso,
      waitMs: waitMin * 60_000,
      // Each poll is two API calls on an App installation every repo shares.
      pollMs: 60_000,
    });
    process.stdout.write(`${r.next}: ${r.reason}${r.pr === null ? "" : ` (PR #${r.pr})`}\n`);
    setOutput("next", r.next);
    setOutput("attempt", String(r.attempt));
    return 0;
  }

  if (second === "after-gates") {
    const s = args["static"];
    const v = args["verification"];
    if (typeof s !== "string" || typeof v !== "string") {
      die("usage: bsf run after-gates --static passed|failed|skipped --verification passed|failed|skipped|not_run");
    }
    const attempt = typeof args["attempt"] === "string" ? Number(args["attempt"]) : 1;
    const decision = afterGates({
      staticGate: s as "passed" | "failed" | "skipped",
      verificationGate: v as "passed" | "failed" | "skipped" | "not_run",
      attempt: Number.isInteger(attempt) && attempt > 0 ? attempt : 1,
      ...(typeof args["summary"] === "string" ? { failureSummary: args["summary"] } : {}),
    });
    process.stdout.write(`${decision.next}: ${decision.reason}\n`);
    setOutput("next", decision.next);
    setOutput("attempt", String("attempt" in decision ? decision.attempt : attempt));
    return 0;
  }

  die("usage: bsf run plan|start|decide|after-gates");
}

/** Fetch the records a command is about to read all of, a hundred to a request. */
async function preloadRecords(gh: GitHub, prefixes: readonly string[]): Promise<void> {
  const { DataRefStore } = await import("./lib/dataref.js");
  await new DataRefStore(gh).preload(prefixes);
}

async function rollupCommand(args: Args): Promise<number> {
  const cfg = await factoryConfig();
  const gh = new GitHub({ repo: requireRepo() });
  const now = nowIso();
  await preloadRecords(gh, ["steps/", "runs/", "work-items/", "brainstorms/", "reports/"]);
  if (args["plan"] !== true) {
    await sweepStaleHolds(gh);
    // Runs whose own finishing step failed are finished here, from the records.
    try {
      const { finishStalledRuns } = await import("./commands/run-lifecycle.js");
      const { publishReport } = await import("./commands/pr-report.js");
      const late = await finishStalledRuns({
        gh,
        now: nowIso,
        maxAttempts: cfg.limits?.retry_cap ?? limit("retry_cap"),
        requestAttempts: cfg.limits?.request_attempts ?? limit("request_attempts"),
        publish: (workItem, pr) => publishReport({ gh, workItem, pr, now: nowIso() }),
        log: (l) => process.stdout.write(`${l}\n`),
      });
      for (const f of late) process.stdout.write(`finished ${f.run} (${f.work_item}), which its own run did not: ${f.next}${f.pr === null ? "" : ` (PR #${f.pr})`}\n`);
    } catch (e) {
      process.stdout.write(`could not look for unfinished runs: ${e instanceof Error ? e.message : String(e)}\n`);
    }
    await runningRuns(gh);
  }
  const { loadBaselines: lb, loadCoverage: lc } = await import("./lib/config.js");
  const loader = new DiskLoader(process.cwd());
  const baselines = await lb(loader);
  const coverage = await lc(loader);

  const ruleCount = Object.keys(baselines.rules ?? {}).length;
  // Each entry is a BaselineRule, not a per-file map: its own keys are
  // `count`, `by_file` and so on. Summing those directly added `count` to the
  // per-file numbers and concatenated the `by_file` object into the total.
  const baselined = Object.values(baselines.rules ?? {}).reduce(
    (total, entry) => total + Object.values(byFileOf(entry)).reduce((x, y) => x + y, 0),
    0,
  );

  const report = await runRollupCommand({
    gh,
    now,
    windowDays: ROLLUP_WINDOW_DAYS,
    maxRuns: cfg.limits?.concurrency?.max_runs ?? 5,
    runnerPin: runnerVersion(),
    harness: cfg.harness ?? "claude-code",
    budget: await budgetState(cfg, gh),
    setupFinished: await gh.setupFinished(),
    guardrails: {
      rules: ruleCount,
      baselined,
      coverage_floor_pct: coverage.floor_pct,
      proposals_pending: loadGuardrails(process.cwd()).guardrails.filter((g) => g.status === "proposed").length,
    },
    health: await measuredHealth(gh, cfg),
    amendmentFits: () => amendmentFits(gh, cfg),
    ...(args["plan"] === true ? { plan: true } : {}),
  });

  process.stdout.write(
    `${report.metrics.runs} run(s) in the last ${report.metrics.window_days} days; ` +
      `${report.metrics.merged} merged; $${report.metrics.spend_usd.toFixed(2)} spent\n` +
      `${report.dispatchReason}\n` +
      (report.amendment === undefined ? "" : `${report.amendment}\n`),
  );
  if (report.paused.length > 0) {
    process.stdout.write(`paused: ${report.paused.join(", ")}\n`);
  }
  // The things nobody else will do: finish a run whose gates never reported,
  // remind whoever work is waiting on, and close what the factory itself
  // filed and later fixed. Never fails the rollup.
  if (args["plan"] !== true) {
    try {
      const { sweep } = await import("./commands/sweep.js");
      const swept = await sweep({ gh, now: nowIso(), maxAttempts: cfg.limits?.retry_cap ?? limit("retry_cap"), requestAttempts: cfg.limits?.request_attempts ?? limit("request_attempts"), force: args["sweep"] === true });
      for (const a of swept.actions) process.stdout.write(`sweep: ${a}\n`);
    } catch (e) {
      process.stdout.write(`sweep could not run: ${e instanceof Error ? e.message : String(e)}\n`);
    }
  }
  await reportApiCalls(gh, now, (t) => process.stdout.write(t));

  if (args["squash-media"] === true) {
    const months = cfg.data?.media_retention_months ?? 12;
    const r = await squashMedia(gh, now, months);
    process.stdout.write(`media: kept ${r.kept}, dropped ${r.dropped}\n`);
  }
  return 0;
}

/** Append to the job's summary page, when there is one. */
function summary(markdown: string): void {
  const path = process.env["GITHUB_STEP_SUMMARY"];
  if (path === undefined || path === "") return;
  try {
    appendFileSync(path, markdown);
  } catch {
    /* a summary is a courtesy; the log line above already says it */
  }
}

/** No step runs longer than this (the longest role timeout is 75 minutes); older holds are swept. */
const STALE_HOLD_SEC = 4 * 3600;

/**
 * `bsf budget reserve --key K --pipeline P --role R --model M
 * [--detection-model M --detection-cap N] [--max-usd N]`: hand this step its
 * allowance out of what is left and hold it, or refuse. Run before the agent
 * starts; a refusal exits 1, so the agent does not run, and says why on the
 * job's summary. The allowance goes to $GITHUB_ENV as BSF_ALLOWANCE_CREDITS,
 * which the role workflow gives gh-aw as the agent's AI-credit cap.
 */
async function budgetReserveCommand(args: Args): Promise<number> {
  const str = (k: string): string | undefined => (typeof args[k] === "string" ? (args[k]) : undefined);
  const key = str("key");
  const pipeline = str("pipeline") ?? "product_work";
  const role = str("role");
  const model = str("model");
  const maxUsd = str("max-usd") === undefined ? undefined : Number(str("max-usd"));
  if (key === undefined || role === undefined || model === undefined || (maxUsd !== undefined && !Number.isFinite(maxUsd))) {
    die("usage: bsf budget reserve --key K --pipeline P --role R --model M [--detection-model M --detection-cap CREDITS] [--max-usd N]");
  }
  const cfg = await factoryConfig();
  // The budget rests on gh-aw's credit cap, which stops Claude Code and was
  // shown not to stop Cursor. On any other harness no ceiling is real.
  if ((cfg.harness ?? "claude-code") !== "claude-code") {
    process.stdout.write(`refused: the factory is set to harness ${String(cfg.harness)}; only Claude Code's spend can be capped\n`);
    setOutput("allowed", "false");
    summary(`### Not started\n\nThe factory is set to the \`${String(cfg.harness)}\` harness. It runs only on Claude Code, the one harness whose spend its budget can stop. Ask Claude Code to update your factory to switch back.\n`);
    return 1;
  }
  const gh = new GitHub({ repo: requireRepo() });
  const { holdStep } = await import("./commands/budget-store.js");
  const { dailyRoleLimitUsd } = await import("./commands/budget.js");
  // Set by the role workflows, which turn gh-aw's own daily check off.
  const daily = process.env["BSF_MAX_DAILY_AI_CREDITS"] === undefined ? undefined : dailyRoleLimitUsd(process.env["BSF_MAX_DAILY_AI_CREDITS"]);
  const outcome = await holdStep(gh, {
    key, pipeline, role, model,
    detectionCapCredits: Number(str("detection-cap") ?? "0"),
    ...(maxUsd === undefined ? {} : { maxUsd }),
  }, { ...budgetLimits(cfg), ...(daily === undefined ? {} : { dailyRoleUsd: daily }) }, nowIso());
  process.stdout.write(`${outcome.ok ? "reserved" : "refused"}: ${outcome.reason}\n`);
  setOutput("allowed", String(outcome.ok));
  if (!outcome.ok) {
    summary(`### Not started: over budget\n\n${outcome.reason}.\n\nThe factory stops before a step could pass the monthly budget. ` +
      `It starts again next month, or when the monthly budget is raised on the dashboard's Factory page.\n`);
    return 1;
  }
  const credits = Math.floor(outcome.allowanceUsd * 100 + 1e-6);
  setOutput("allowance_credits", String(credits));
  const envFile = process.env["GITHUB_ENV"];
  if (envFile !== undefined) appendFileSync(envFile, `BSF_ALLOWANCE_CREDITS=${credits}\n`);
  summary(`This step may spend up to $${outcome.allowanceUsd.toFixed(2)} (${credits} AI credits).\n`);
  return 0;
}

/**
 * `bsf budget measure --key K --model M --detection-artifact NAME --out PATH`:
 * in the role's agent job, after the agent, write what it spent for the
 * caller's settle job to read.
 */
async function budgetMeasureCommand(args: Args): Promise<number> {
  const str = (k: string): string | undefined => (typeof args[k] === "string" ? (args[k]) : undefined);
  const out = str("out");
  const key = str("key");
  const model = str("model");
  if (out === undefined || key === undefined || model === undefined) {
    die("usage: bsf budget measure --key K --model M --detection-artifact NAME --out PATH");
  }
  const { readAwfCost } = await import("./lib/awf-cost.js");
  const cost = readAwfCost(sessionDirs(args), model);
  // An agent step that was skipped made no request: that is a measured zero,
  // not a missing measure to charge at the whole allowance.
  const neverRan = cost === null && str("agent-outcome") === "skipped";
  const tokens = measuredTokens(cost);
  const measure: BudgetMeasure = {
    schema: "budget-measure/1",
    key,
    model,
    ...(str("pipeline") === undefined ? {} : { pipeline: str("pipeline")! }),
    agent_usd: neverRan ? 0 : cost?.usd ?? null,
    detection_artifact: str("detection-artifact") ?? "",
    // Tokens are written only when the session evidence held some, so the
    // step record can leave them out instead of showing a zero.
    ...(tokens === undefined ? {} : { tokens }),
  };
  mkdirSync(dirname(out), { recursive: true });
  writeFileSync(out, `${JSON.stringify(measure, null, 2)}\n`);
  process.stdout.write(`${key}: agent ${measure.agent_usd === null ? "not measured (the whole allowance will be charged)" : `$${measure.agent_usd.toFixed(4)}`}\n`);
  return 0;
}

/**
 * `bsf budget settle --key K [--measured PATH] [--detection-dir DIR]
 * [--detection-model M] [--agent-aic N] [--detection-aic N] [--pipeline P]`:
 * replace a step's hold with what it measured. A missing number is charged
 * its allowance, never as zero.
 */
async function budgetSettleCommand(args: Args): Promise<number> {
  const str = (k: string): string | undefined => (typeof args[k] === "string" ? (args[k]) : undefined);
  const key = str("key");
  if (key === undefined) die("usage: bsf budget settle --key K [--measured PATH] [--detection-dir DIR] [--not-run]");
  const release = args["not-run"] === true;
  let agentUsd = creditsToUsd(str("agent-aic"));
  let pipeline = str("pipeline");
  const measuredPath = str("measured");
  // What the agent job said about the step besides its cost: the model it ran
  // on and the tokens it used. They go into the step record when they are known.
  let stepModel: string | undefined;
  let stepTokens: BudgetMeasure["tokens"] | undefined;
  if (measuredPath !== undefined && existsSync(measuredPath)) {
    try {
      const m = JSON.parse(readFileSync(measuredPath, "utf8")) as BudgetMeasure;
      if (m.key === key && typeof m.agent_usd === "number") agentUsd = m.agent_usd;
      if (m.key === key && pipeline === undefined && typeof m.pipeline === "string") pipeline = m.pipeline;
      if (m.key === key && typeof m.model === "string" && m.model.trim() !== "") stepModel = m.model.trim();
      if (m.key === key && m.tokens !== undefined && Number.isFinite(m.tokens.in) && Number.isFinite(m.tokens.out)) stepTokens = m.tokens;
    } catch {
      /* an unreadable measure is a missing one: the allowance is charged */
    }
  }
  // The measure did not arrive (a failed download, say). Charging now would
  // give up the measured cost for the allowance; the hold stays, and the
  // rollup settles it from the run's own artifacts.
  if (!release && measuredPath !== undefined && !existsSync(measuredPath) && agentUsd === null) {
    process.stdout.write(`::warning::${key}: its measure did not arrive, so the hold stays; a rollup settles it from the artifact budget-${key}\n`);
    return 0;
  }
  let detUsd = creditsToUsd(str("detection-aic"));
  const detDir = str("detection-dir");
  if (detUsd === null && detDir !== undefined) detUsd = detectionUsd(detDir, str("detection-model") ?? DETECTION.model, (l) => process.stdout.write(`${l}\n`));
  const gh = new GitHub({ repo: requireRepo() });
  const { chargeStep } = await import("./commands/budget-store.js");
  try {
    const r = await chargeStep(gh, {
      key, agentUsd, detectionUsd: detUsd,
      ...(pipeline === undefined ? {} : { pipeline }),
      ...(release ? { release: true } : {}),
      model: stepModel,
      tokens: stepTokens,
      now: nowIso(),
      billedMinutes: (run) => billedMinutes(gh, run),
    });
    process.stdout.write(`${key}: ${r.reason}\n`);
  } catch (e) {
    // A spent hour is not a broken pipeline: the hold stays, the measure is in
    // the run's artifacts, and a rollup charges it when it can write. A step
    // that did not run leaves no measure, so its release has to land here.
    if (release || rateLimited(e instanceof Error ? e.message : String(e)) === null) throw e;
    process.stdout.write(`::warning::${key}: GitHub's rate limit is spent, so the hold stays; a rollup settles it from the artifact budget-${key}\n`);
  }
  return 0;
}

/**
 * Replaces this month's step charges with what the AWF proxy metered, once
 * (commands/budget-rederive.ts). The step files, the budget and the marker
 * that stops a second pass are one commit.
 */
async function rederiveMonth(gh: GitHub, store: import("./lib/store.js").FactoryStore): Promise<void> {
  const { corrections, correctedBudget, meteredFrom, rederivedPath } = await import("./commands/budget-rederive.js");
  const { unrecordedCharge } = await import("./commands/budget.js");
  const { githubSweepDeps } = await import("./commands/budget-sweep.js");
  const { RefMoved } = await import("./lib/dataref.js");
  const month = nowIso().slice(0, 7);
  if ((await store.data.read(rederivedPath(month))) !== null) return;
  const raw = await store.data.readJson<BudgetDoc>(BUDGET_PATH);
  if (raw === null || raw.schema !== "budget/2" || raw.month !== month) return;
  const steps = await stepRecords<Omit<import("./commands/budget-rederive.js").StepOnRef, "path">>(store);
  const deps = githubSweepDeps(gh, (l) => void process.stdout.write(`${l}\n`));
  const found = await corrections(steps, month, async (run) => {
    const list = await gh
      .get<{ artifacts: { name: string; expired: boolean }[] }>(`repos/${gh.repo}/actions/runs/${run}/artifacts?per_page=100`)
      .catch(ifBroken("the usage artifacts of a run", ({ artifacts: [] }), "Its charges are left out."));
    const out = [];
    for (const a of list.artifacts.filter((x) => !x.expired && x.name.endsWith("-usage"))) {
      const dir = await deps.artifact(Number(run), a.name).catch(ifBroken("a run's usage artifact", null, "Its charges are left out."));
      const m = dir === null ? null : meteredFrom(dir);
      if (m !== null) out.push(m);
    }
    return out;
  });
  const pipelines = new Map<string, string>();
  for (const c of found.changes) {
    const dir = await deps.artifact(Number(c.key.split("-")[0]), `budget-${c.key}`).catch(ifBroken("a budget artifact", null, "Its pipeline is not corrected."));
    const file = dir === null ? null : join(dir, "measure.json");
    if (file === null || !existsSync(file)) continue;
    const m = JSON.parse(readFileSync(file, "utf8")) as { pipeline?: string };
    if (typeof m.pipeline === "string") pipelines.set(c.key, m.pipeline);
  }
  for (let attempt = 0; ; attempt++) {
    const head = await store.data.pin();
    try {
      const current = await store.data.readJson<BudgetDoc>(BUDGET_PATH);
      if (current === null || current.month !== month || (await store.data.read(rederivedPath(month))) !== null) return;
      const changes = [];
      for (const c of found.changes) {
        const step = await store.data.readJson<Record<string, unknown>>(c.path);
        if (step !== null) changes.push({ path: c.path, content: `${JSON.stringify({ ...step, cost_usd: c.to }, null, 2)}\n` });
      }
      const doc = correctedBudget(current, found.changes, (k) => pipelines.get(k) ?? null, nowIso());
      const to = new Map(found.changes.map((c) => [c.path, c.to]));
      const missing = unrecordedCharge(doc, steps.map((s) => ({ at: s.at, cost_usd: to.get(s.path) ?? s.cost_usd })), nowIso());
      if (missing !== null) changes.push({ path: missing.path, content: `${JSON.stringify(missing.record, null, 2)}\n` });
      const marker = { month, at: nowIso(), corrected: found.changes, kept_as_charged: found.unmatched, unrecorded_usd: missing?.record["cost_usd"] ?? 0 };
      await store.data.commit(
        [...changes, { path: BUDGET_PATH, content: `${JSON.stringify(doc, null, 2)}\n` }, { path: rederivedPath(month), content: `${JSON.stringify(marker, null, 2)}\n` }],
        `budget: ${month} corrected to what was metered`,
        head,
      );
      const delta = found.changes.reduce((n, c) => n + c.to - c.from, 0);
      process.stdout.write(`${month}: ${found.changes.length} step charges corrected to what was metered (${delta < 0 ? "-" : "+"}$${Math.abs(delta).toFixed(4)}); ${found.unmatched.length} kept as charged, with no usage record left\n`);
      return;
    } catch (e) {
      if (!(e instanceof RefMoved) || attempt >= 4) throw e;
    } finally {
      store.data.unpin();
    }
  }
}

/** Every step record that says what it cost and when. */
async function stepRecords<T extends { readonly at: string; readonly cost_usd: number }>(store: import("./lib/store.js").FactoryStore): Promise<(T & { readonly path: string })[]> {
  const out: (T & { path: string })[] = [];
  for (const path of (await store.data.list("steps/")).filter((n) => n.endsWith(".json"))) {
    // A record that cannot be read stops the step: leaving it out would understate what was spent.
    const d = await store.data.readJson<T>(path);
    if (d !== null && typeof d.cost_usd === "number" && typeof d.at === "string") out.push({ ...d, path });
  }
  return out;
}

/**
 * `bsf budget verify`: budget.json and steps/ must agree to the cent. When
 * they do not, say so, file a factory_health item once, and exit 1.
 */
async function budgetVerifyCommand(): Promise<number> {
  const gh = new GitHub({ repo: requireRepo() });
  await preloadRecords(gh, ["steps/"]);
  const { FactoryStore, LEDGER, json, workItemPath } = await import("./lib/store.js");
  const store = new FactoryStore(gh);
  // Once a month at most, and only ever from the proxy's own records. A
  // failure here leaves the month as it was, to be tried again next time.
  await rederiveMonth(gh, store).catch((e: unknown) => process.stdout.write(`could not correct this month's charges (${e instanceof Error ? e.message : String(e)})\n`));
  // The budget and the steps are read from one commit, so a step settling
  // meanwhile cannot make them disagree.
  await store.data.pin();
  const raw = await store.data.readJson<BudgetDoc>(BUDGET_PATH);
  const doc = raw !== null && raw.schema === "budget/2" ? raw : null;
  const steps = await stepRecords<{ at: string; cost_usd: number }>(store);
  store.data.unpin();
  const { verifySpend, spendMismatchItem } = await import("./commands/budget.js");
  const v = verifySpend(doc, steps);
  process.stdout.write(`budget.json $${v.budget_usd.toFixed(4)}, steps/ $${v.steps_usd.toFixed(4)}: ${v.ok ? "they agree" : `they differ by $${v.difference_usd.toFixed(4)}`}\n`);
  if (v.ok) return 0;
  const { fingerprint } = await import("./commands/intake.js");
  const { workItemId } = await import("./lib/ids.js");
  const now = nowIso();
  const ledger = await store.ledger(now);
  const fp = fingerprint({ title: "factory_health", body: "spend_mismatch" });
  if (!ledger.open.some((o: { fingerprint?: string; status: string }) => o.fingerprint === fp && o.status === "queued")) {
    const id = workItemId(Date.parse(now));
    const item = spendMismatchItem(v, id, fp, now);
    await store.put(
      [
        { path: workItemPath(id), content: json(item) },
        { path: LEDGER, content: json({ ...ledger, updated_at: now, open: [...ledger.open, { work_item: id, pipeline: "factory_health", status: "queued", fingerprint: fp, priority: "high", created_at: now, fixes: ["spend_mismatch"] }] }) },
      ],
      "budget verify: spend records disagree",
    );
  }
  return 1;
}

/**
 * `bsf budget minutes`: Actions minutes billed this month, from the steps'
 * billed_minutes, against the plan's limit. A null limit (public repos,
 * where standard runners are free) is never exceeded.
 */
async function budgetMinutesCommand(): Promise<number> {
  const cfg = await factoryConfig();
  const gh = new GitHub({ repo: requireRepo() });
  const { FactoryStore } = await import("./lib/store.js");
  const store = new FactoryStore(gh);
  const month = nowIso().slice(0, 7);
  let used = 0;
  await store.data.pin();
  for (const n of (await store.data.list("steps/")).filter((x) => x.endsWith(".json"))) {
    // A record that cannot be read stops this count: leaving it out would under-count the minutes used.
    const d = await store.data.readJson<{ at?: string; billed_minutes?: number }>(n);
    if (d !== null && typeof d.at === "string" && d.at.startsWith(month) && typeof d.billed_minutes === "number") used += d.billed_minutes;
  }
  const limit = cfg.budget?.monthly_actions_minutes ?? null;
  setOutput("minutes_used", String(used));
  if (limit === null) {
    process.stdout.write(`${used} Actions minutes billed this month; no limit applies here\n`);
    return 0;
  }
  process.stdout.write(`${used} of ${limit} Actions minutes billed this month${used > limit ? ": over the limit" : ""}\n`);
  return used > limit ? 1 : 0;
}

/** Minutes GitHub billed for a run, from its timing; null when unreadable. */
async function billedMinutes(gh: GitHub, runId: string): Promise<number | null> {
  try {
    const t = await gh.get<{ run_duration_ms?: number; billable?: Record<string, { total_ms?: number }> }>(`repos/${gh.repo}/actions/runs/${runId}/timing`);
    const ms = Object.values(t.billable ?? {}).reduce((a, b) => a + (b.total_ms ?? 0), 0);
    return ms > 0 ? Math.ceil(ms / 60_000) : null;
  } catch {
    return null;
  }
}

/** `bsf budget status`: spent, held and left, for a person reading a log. */
async function budgetStatusCommand(): Promise<number> {
  const cfg = await factoryConfig();
  const gh = new GitHub({ repo: requireRepo() });
  const { FactoryStore } = await import("./lib/store.js");
  const raw = await new FactoryStore(gh).data.readJson<BudgetDoc>(BUDGET_PATH);
  const doc = raw !== null && raw.schema === "budget/2" ? rollMonth(raw, nowIso()) : null;
  const limit = budgetLimits(cfg).monthlyUsd;
  if (doc === null) {
    process.stdout.write(`nothing spent this month; budget $${limit.toFixed(2)}\n`);
    return 0;
  }
  const spent = Object.values(doc.spent_usd).reduce((a, b) => a + b, 0);
  const held = Math.max(0, Math.round((used(doc) - spent) * 10_000) / 10_000);
  process.stdout.write(
    `${doc.month}: spent $${spent.toFixed(4)}, held by running steps $${held.toFixed(4)}, ` +
      `left $${(limit - spent - held).toFixed(4)} of $${limit.toFixed(2)}\n`,
  );
  for (const [p, v] of Object.entries(doc.spent_usd)) process.stdout.write(`  ${p}: $${v.toFixed(4)}\n`);
  for (const f of doc.inflight) process.stdout.write(`  running ${f.key} (${f.role}): holds $${(f.agent_ceiling_usd + f.detection_ceiling_usd).toFixed(2)}\n`);
  return 0;
}

/** Whether the budget has room for a sandbox amendment's largest step: one setup round. */
async function amendmentFits(gh: GitHub, cfg: Awaited<ReturnType<typeof factoryConfig>>): Promise<{ ok: boolean; reason: string }> {
  const { FactoryStore } = await import("./lib/store.js");
  // A budget record that is there and cannot be read stops the step; it is never read as "no spend yet".
  const raw = await new FactoryStore(gh).data.readJson<BudgetDoc>(BUDGET_PATH);
  const doc = raw !== null && raw.schema === "budget/2" ? raw : null;
  return canStart(doc, budgetLimits(cfg), "setup", nowIso());
}

/**
 * Settle holds whose step has ended but never settled: from the step's own
 * measure, in its run's artifacts, and its allowance only when there is
 * none. Run by the rollup and before a repair is started.
 */
async function sweepStaleHolds(gh: GitHub): Promise<void> {
  const { FactoryStore } = await import("./lib/store.js");
  const { staleHolds, githubSweepDeps } = await import("./commands/budget-sweep.js");
  const store = new FactoryStore(gh);
  const now = nowIso();
  const raw = await store.data.readJson<BudgetDoc>(BUDGET_PATH);
  if (raw === null || raw.schema !== "budget/2" || raw.inflight.length === 0) return;
  const log = (l: string): void => void process.stdout.write(`${l}\n`);
  const verdicts = await staleHolds(raw, now, STALE_HOLD_SEC, githubSweepDeps(gh, log));
  if (verdicts.length === 0) return;
  const { chargeStep } = await import("./commands/budget-store.js");
  for (const v of verdicts) {
    await chargeStep(gh, { key: v.key, agentUsd: v.agentUsd, detectionUsd: v.detectionUsd, ...(v.pipeline === undefined ? {} : { pipeline: v.pipeline }), model: v.model, tokens: v.tokens, now });
    log(`budget: settled ${v.key}: ${v.why}`);
  }
}

async function budgetCommand(args: Args): Promise<number> {
  const cfg = await factoryConfig();
  const gh = new GitHub({ repo: requireRepo() });
  const state = await budgetState(cfg, gh);
  const paused = pausedPipelines(state);
  if (paused.length === 0) {
    process.stdout.write("every pipeline is within its share\n");
  } else {
    process.stdout.write(`paused: ${paused.join(", ")}\n`);
  }
  // With --pipeline, `paused` is a yes/no for that one pipeline, which is
  // what a workflow's `if:` can test. It is also yes before setup merges,
  // when there is no sandbox for the work to run in.
  const pipeline = args["pipeline"];
  if (typeof pipeline === "string") {
    const setupDone = await gh.setupFinished();
    if (!setupDone) process.stdout.write("setup has not finished: nothing runs until its PR merges\n");
    setOutput("paused", String(!setupDone || (paused as readonly string[]).includes(pipeline)));
    return 0;
  }
  setOutput("paused", paused.join(","));
  return 0;
}

async function mergeCommand(args: Args): Promise<number> {
  const cfg = await factoryConfig();
  const gh = new GitHub({ repo: requireRepo() });
  const autoMerge: Record<string, boolean> = {};
  for (const [name, p] of Object.entries(cfg.pipelines ?? {})) {
    autoMerge[name] = p.auto_merge === true;
  }
  const report = await runMergeCommand({
    gh,
    now: nowIso(),
    policy: await loadPolicy(new DiskLoader(process.cwd())),
    // "auto" falls back until native-queue detection exists; say "native" to use it.
    nativeQueue: cfg.enforcement?.merge_queue === "native",
    autoMerge,
    appLogins: appLogins(),
    ...(args["apply"] === true ? { apply: true } : {}),
  });
  process.stdout.write(`${report.considered} factory PR(s); next: ${report.action.kind} #${report.action.pr} — ${report.action.reason}\n`);
  for (const b of report.blocked) process.stdout.write(`  #${b.pr} blocked: ${b.reason}\n`);
  if (report.applied !== null) process.stdout.write(`${report.applied}\n`);
  setOutput("action", report.action.kind);
  return 0;
}

/**
 * `bsf garden`: the nightly run, in four commands the workflow calls in order.
 *
 * - `plan` reads the audit record and says which formal checks are due. It
 *   reads the factory's data and runs nothing from the repo.
 * - `check` runs the static tools and those formal checks. They run the
 *   repo's own code, so this step is given no token and no key.
 * - the bare command reads what `check` found, reads the written rules with a
 *   model, files the cleanup, and says when the verifier must audit the
 *   running app.
 * - `runtime-result` reads that audit's answers once the verifier is done.
 *
 * Run by hand with none of the flags, it plans, checks and audits in one go.
 */
async function gardenCommand(second: string | undefined, args: Args): Promise<number> {
  const root = process.cwd();
  const { loadGuardrails } = await import("./lib/guardrails.js");
  const list = loadGuardrails(root);
  const garden = await import("./commands/garden.js");
  const { AUDIT_PATH } = await import("./lib/garden-audit.js");
  const usage = "usage: bsf garden [--plan] [--checked PATH] | plan --out PATH | check --plan PATH --out PATH | runtime-result [--plan] | record-audit [--commit SHA]";
  const staticTools = async (): Promise<import("./commands/garden.js").GardenChecked["static"]> => {
    const { runStaticTools } = await import("./commands/gates-run.js");
    const r = await runStaticTools(root, await declaredChecks());
    return { results: r.results, unavailable: r.unavailable };
  };

  if (second === "check") {
    // No token, no key: the tools below run the repo's own code.
    const planFile = args["plan"];
    const out = args["out"];
    if (typeof planFile !== "string" || typeof out !== "string") die(usage);
    const plan = JSON.parse(readFileSync(planFile, "utf8")) as import("./commands/garden.js").GardenPlan;
    const checked = await garden.checkGarden({ root, list, plan, staticTools });
    writeFileSync(out, `${JSON.stringify(checked)}\n`);
    process.stdout.write(`static tools: ${checked.static.results.reduce((n, r) => n + r.findings.length, 0)} finding(s); formal checks run: ${plan.formal.length}, failed: ${checked.formal.failed.length}\n`);
    return 0;
  }

  const cfg = await factoryConfig();
  const gh = new GitHub({ repo: requireRepo() });
  const now = nowIso();
  const { FactoryStore } = await import("./lib/store.js");
  const store = new FactoryStore(gh);
  if (second === "plan") {
    const out = args["out"];
    if (typeof out !== "string") die(usage);
    const plan = garden.planGarden(list, await store.get(AUDIT_PATH, "garden-audit"), root);
    writeFileSync(out, `${JSON.stringify(plan)}\n`);
    process.stdout.write(`${plan.formal.length} formal check(s) due since ${plan.since.slice(0, 10)}\n`);
    return 0;
  }
  const surfaces = async (): Promise<readonly import("./commands/garden.js").PartRef[]> => {
    try {
      const { loadContext } = await import("./lib/picture.js");
      const { contextSource } = await import("./commands/picture-command.js");
      const ctx = await loadContext(contextSource(store, root), now);
      return garden.withUnplacedChecks(list, ctx.lookAt.filter((s) => s.kind !== "none").map((s) => ({ name: s.name, paths: s.paths })));
    } catch (e) {
      factoryBroke(`the picture of the product could not be read (${e instanceof Error ? e.message : String(e)}), so the running-app checks are asked for everything`);
      return garden.withUnplacedChecks(list, []);
    }
  };
  if (second === "record-audit") {
    const commit = typeof args["commit"] === "string" && args["commit"] !== "" ? args["commit"] : undefined;
    const audit = await garden.recordAudit({ gh, root, now, list, surfaces: await surfaces(), ...(commit === undefined ? {} : { commit }) });
    process.stdout.write(`recorded: ${Object.keys(audit.files).length} file(s) and ${Object.keys(audit.parts).length} part(s) of the product checked at ${audit.commit.slice(0, 10)}\n`);
    return 0;
  }
  const state = await budgetState(cfg, gh);
  if (pausedPipelines(state).includes("gardening")) {
    process.stdout.write("gardening is over its budget share; nothing audited tonight\n");
    return 0;
  }
  // Before setup merges there is no sandbox to build in, and nothing
  // gardening files could run; it would only queue up.
  if (!(await gh.setupFinished())) {
    process.stdout.write("setup has not finished; nothing audited tonight\n");
    return 0;
  }
  const running = await runningRuns(gh);
  const freeSlots = Math.max(0, (cfg.limits?.concurrency?.max_runs ?? 5) - running);
  if (second === "runtime-result") {
    const r = await garden.runtimeResult({ gh, now, list, freeSlots, ...(args["plan"] === true ? { plan: true } : {}) });
    if (r === null) {
      process.stdout.write("no runtime audit was asked for\n");
      return 0;
    }
    process.stdout.write(`runtime audit: ${r.held.length} check(s) hold, ${r.broken.length} broken, ${r.unanswered.length} not answered; filed ${r.filed.length}, dispatched ${r.dispatched.length}\n`);
    return 0;
  }
  if (second !== undefined) die(usage);

  const checked =
    typeof args["checked"] === "string"
      ? (JSON.parse(readFileSync(args["checked"], "utf8")) as import("./commands/garden.js").GardenChecked)
      : await garden.checkGarden({ root, list, plan: garden.planGarden(list, await store.get(AUDIT_PATH, "garden-audit"), root), staticTools });
  const key = process.env["ANTHROPIC_API_KEY"] ?? "";
  const ai = key === "" ? null : await gardenAI(cfg, gh, key, now);
  if (ai === null) process.stdout.write("no model key here, so the written rules are not read tonight\n");
  const report = await garden.runGarden({
    gh, now, root, list, ai, freeSlots, checked,
    surfaces: await surfaces(),
    ...(args["plan"] === true ? { plan: true } : {}),
  });
  const k = report.byKind;
  process.stdout.write(
    `found ${report.violations} violation(s) (${k.static} static, ${k.formal} formal, ${k.prose} written rule, ${k.runtime} runtime); ` +
      `filed ${report.filed.length}; dispatched ${report.dispatched.length}\n`,
  );
  for (const c of report.held) process.stdout.write(`  held until tomorrow, its files overlap another cleanup: ${c}\n`);
  for (const n of report.notes) process.stdout.write(`  ${n}\n`);
  if (report.unread > 0) process.stdout.write(`  ${report.unread} file(s) not read tonight${report.proseStopped === null ? "" : `: ${report.proseStopped}`}; they go first next run\n`);
  if (report.runtime !== null) {
    process.stdout.write(`  runtime audit for: ${report.runtime.parts.join(", ")}\n`);
    setOutput("audit_work_item", report.runtime.workItem);
    setOutput("audit_commit", report.runtime.commit);
    const loadedM = loadManifest(process.cwd());
    setOutput("host_access", String(loadedM.kind === "ok" && servesOnHost(loadedM.manifest, trustedRoot() ?? process.cwd())));
  }
  return 0;
}

/** The prose audit's two models and its money: held before the first call, charged after the last. */
async function gardenAI(cfg: FactoryConfig, gh: GitHub, apiKey: string, now: string): Promise<import("./commands/garden.js").GardenAI> {
  const { anthropicComplete } = await import("./commands/chief-of-staff.js");
  const { PRICES } = await import("./lib/prices.js");
  const flagModel = modelFor(cfg, "garden_flag");
  const confirmModel = modelFor(cfg, "garden_confirm");
  for (const m of [flagModel, confirmModel]) {
    if (PRICES[m] === undefined) die(`there is no list price for ${m}, so its spend cannot be capped. Set models.garden_flag and models.garden_confirm to priced models.`);
  }
  const key = `${process.env["GITHUB_RUN_ID"] ?? Date.now()}-${process.env["GITHUB_RUN_ATTEMPT"] ?? "1"}-garden`;
  return {
    flag: anthropicComplete(apiKey, flagModel),
    confirm: anthropicComplete(apiKey, confirmModel),
    flagModel,
    confirmModel,
    reserve: async () => {
      const { holdStep } = await import("./commands/budget-store.js");
      const r = await holdStep(gh, { key, pipeline: "gardening", role: "garden", model: confirmModel, detectionCapCredits: 0 }, budgetLimits(cfg), now);
      return r.ok ? { allowanceUsd: r.allowanceUsd } : { refused: r.reason };
    },
    settle: async (spent) => {
      const { chargeStep } = await import("./commands/budget-store.js");
      const r = await chargeStep(gh, {
        key, agentUsd: spent.usd, detectionUsd: 0, pipeline: "gardening", model: confirmModel,
        tokens: { in: spent.tokensIn, out: spent.tokensOut }, now: nowIso(),
      });
      process.stdout.write(`${key}: ${r.reason}\n`);
    },
  };
}

async function conflictsCommand(args: Args, second?: string, third?: string): Promise<number> {
  const gh = new GitHub({ repo: requireRepo() });
  if (second === "context") {
    // `bsf conflicts context WORK_ITEM --out DIR`: what a rebuild works from.
    if (third === undefined || typeof args["out"] !== "string") die("usage: bsf conflicts context WORK_ITEM --out DIR");
    const { FactoryStore, workItemPath } = await import("./lib/store.js");
    const item = await new FactoryStore(gh).get<{ pr?: number | null }>(workItemPath(third), "work-item");
    if (item === null || typeof item.pr !== "number") die(`${third} has no PR to rebuild`);
    const { rebuildContext } = await import("./commands/conflicts.js");
    const ctx = await rebuildContext(gh, item.pr);
    mkdirSync(args["out"], { recursive: true });
    writeFileSync(join(args["out"], "change.diff"), ctx.change);
    writeFileSync(join(args["out"], "main-since.diff"), ctx.mainSince);
    writeFileSync(join(args["out"], "files.txt"), `${ctx.files.join("\n")}\n`);
    process.stdout.write(`PR #${item.pr}: ${ctx.files.length} file(s); main changed ${ctx.mainSince === "" ? "none" : "some"} of them since\n`);
    return 0;
  }
  if (second === "button") {
    // `bsf conflicts button --pr N`: the "Rebuild on main" check button.
    const pr = Number(args["pr"]);
    if (!Number.isInteger(pr) || pr <= 0) die("usage: bsf conflicts button --pr N");
    const { rebuildFromButton } = await import("./commands/conflicts.js");
    process.stdout.write(`${await rebuildFromButton(gh, pr, nowIso())}\n`);
    return 0;
  }
  const checksToken = process.env["CHECKS_TOKEN"];
  const report = await runConflictsCommand({
    gh,
    now: nowIso(),
    ...(process.env["GITHUB_SHA"] ? { main: process.env["GITHUB_SHA"] } : {}),
    ...(args["no-dispatch"] === true ? { dispatch: false } : {}),
    ...(checksToken === undefined || checksToken === "" ? {} : { checks: new GitHub({ repo: requireRepo(), token: checksToken }) }),
  });
  process.stdout.write(
    `${report.conflicting.length} conflicting, ${report.clean.length} clean, ${report.unknown.length} undetermined\n`,
  );
  if (report.dispatched.length > 0) {
    process.stdout.write(`  rebuilding: ${report.dispatched.join(", ")}\n`);
  }
  if (report.queued.length > 0) {
    // One rebuild at a time: the rest start when this one lands, or at the
    // next scheduled scan if it never does.
    process.stdout.write(`  queued behind it: ${report.queued.join(", ")}\n`);
  }
  if (report.unknown.length > 0) {
    // Not reported as clean: GitHub had not finished computing mergeability.
    process.stdout.write(`  still unknown after retries: ${report.unknown.map((p) => `#${p}`).join(", ")}\n`);
  }
  return 0;
}

async function reviewCommand(second: string | undefined, args: Args): Promise<number> {
  const cfg = await factoryConfig();
  const gh = new GitHub({ repo: requireRepo() });

  if (second === "due") {
    // A manual dispatch with force=true always reviews. The workflow passed
    // this flag from the start and nothing read it.
    if (args["force"] === true || args["force"] === "true") {
      process.stdout.write("due: forced by the dispatcher\n");
      setOutput("due", "true");
      setOutput("reason", "forced");
      return 0;
    }
    const r = await runReviewDue({
      gh,
      now: nowIso(),
      ...(cfg.review?.every_days === undefined ? {} : { everyDays: cfg.review.every_days }),
      ...(cfg.review?.run_early_at_runs === undefined ? {} : { earlyAtRuns: cfg.review.run_early_at_runs }),
      ...(cfg.review?.skip_below_runs === undefined ? {} : { minRuns: cfg.review.skip_below_runs }),
    });
    process.stdout.write(`${r.due ? "due" : "not due"}: ${r.reason}\n`);
    setOutput("due", String(r.due));
    setOutput("reason", r.reason);
    setOutput("runs_since", String(r.runsSinceLastReview));
    return 0;
  }

  if (second === "route") {
    const file = args["failures"];
    if (typeof file !== "string") die("usage: bsf review route --failures PATH");
    const failures = JSON.parse(readFileSync(file, "utf8")) as ScoredFailure[];
    const r = await runReviewRoute({
      gh,
      now: nowIso(),
      failures,
      ...(args["plan"] === true ? { plan: true } : {}),
    });
    for (const p of r.problems) {
      process.stdout.write(`${p.tag} (${p.occurrences}x) -> hardening: ${p.why}\n`);
    }
    for (const u of r.unrouted) process.stdout.write(`${u.tag} in ${u.run}: not routed, ${u.reason}\n`);
    process.stdout.write(`filed ${r.filed.length}, dispatched ${r.dispatched.length}\n`);
    return 0;
  }

  die("usage: bsf review due|route");
}

async function syncCommand(args: Args): Promise<number> {
  const gh = new GitHub({ repo: requireRepo() });
  const branch = typeof args["branch"] === "string" ? args["branch"] : (await gh.defaultBranch());
  const report = await runSyncCommand({
    gh,
    branch,
    requiredChecks: FACTORY_REQUIRED_CHECKS,
    requireReview: false,
    ...(args["apply"] === true ? { apply: true } : {}),
  });
  process.stdout.write(
    `${branch}: ${report.existed ? "protection exists" : "no protection yet"}; ` +
      `adding ${report.added.length} check(s), keeping ${report.kept.length}\n`,
  );
  for (const d of report.declinedToLoosen) process.stdout.write(`  left alone: ${d}\n`);
  if (!report.applied) process.stdout.write("nothing applied (pass --apply)\n");
  return 0;
}

/**
 * The policy, when there is one, keeping "there isn't one" apart from
 * "there is one and it is wrong".
 *
 * `repo-prose` runs during setup too, before `.factory/` exists, so a missing
 * policy is an ordinary answer. An *invalid* one is not, and swallowing it
 * would be the worst outcome here: a repo whose policy has a typo would
 * silently lose every prose path it declared and never hear why.
 */
async function policyOrNull(root: string): Promise<{ policy: Policy | null; invalid: string | null }> {
  if (!existsSync(resolveRead(root, POLICY_PATH))) return { policy: null, invalid: null };
  try {
    return { policy: await loadPolicy(new DiskLoader(root)), invalid: null };
  } catch (err) {
    return { policy: null, invalid: (err as Error).message };
  }
}

/**
 * `bsf repo-prose` — the repo's own conventions, for a role to read.
 *
 * Resolved on every run rather than recorded once at setup. An index written
 * at setup is a second thing to keep current and is wrong the moment someone
 * adds a `CONVENTIONS.md`; these names are cheap to check and always right.
 */
async function repoProseCommand(args: Args): Promise<number> {
  const root = typeof args["root"] === "string" ? args["root"] : process.cwd();
  const { policy, invalid } = await policyOrNull(root);
  if (invalid !== null) {
    // Loud, but not fatal. A role should still read AGENTS.md when the thing
    // that is broken is a path list it does not depend on.
    process.stderr.write(`${POLICY_PATH} is invalid, so any prose it declares is not being read:\n${invalid}\n`);
  }
  const scan = scanProse(root, policy);
  const text = args["json"] === true ? JSON.stringify(scan, null, 2) : renderProse(scan);
  const out = args["out"];
  if (typeof out === "string") {
    mkdirSync(dirname(out), { recursive: true });
    writeFileSync(out, `${text}\n`);
  } else {
    process.stdout.write(`${text}\n`);
  }
  for (const r of scan.refused) {
    process.stderr.write(`refused ${r}: .factory/, .github/workflows/ and .git/ are never prose\n`);
  }
  return 0;
}

/**
 * `bsf prose-budget` — a gate on the size of always-loaded prose.
 *
 * `AGENTS.md` and its kind are read on every build and every gardening run, so
 * a line added there is paid for on every run for as long as the repo exists.
 * The command fails only when this checkout made one of those files larger
 * and left it over the cap. A file the owners already wrote, which this
 * change did not grow, passes, and the output says so without calling it a
 * failure. Past the cap, a new practice has to replace one already there.
 */
async function proseBudgetCommand(args: Args): Promise<number> {
  const root = typeof args["root"] === "string" ? args["root"] : process.cwd();
  const { policy, invalid } = await policyOrNull(root);
  if (invalid !== null) {
    // A gate reads policy.yaml to know the budget. An unreadable policy is a
    // failure, not a pass at the default.
    process.stderr.write(`${POLICY_PATH} is invalid, so the prose budget cannot be read:\n${invalid}\n`);
    return 1;
  }
  const scan = scanProse(root, policy);
  const budget = budgetBytes(policy);
  const paths = alwaysLoaded(scan).map((d) => d.path);
  const prior = proseBaseSizes(root, paths);
  const current: Record<string, number> = {};
  for (const p of paths) current[p] = prosePayload(root, p);
  const verdict = budgetVerdict(scan, budget, prior, current);
  const grown = new Set(verdict.over.map((o) => o.path));

  for (const d of alwaysLoaded(scan)) {
    if (grown.has(d.path)) {
      process.stdout.write(`OVER ${d.path}\t${d.bytes}/${budget} bytes, grown past the cap\n`);
    } else if (d.bytes > budget) {
      process.stdout.write(`ok   ${d.path}\t${d.bytes}/${budget} bytes, already over the cap and not grown here\n`);
    } else {
      process.stdout.write(`ok   ${d.path}\t${d.bytes}/${budget} bytes\n`);
    }
  }
  if (verdict.ok) {
    process.stdout.write(`no always-loaded prose file grew past ${budget} bytes\n`);
    return 0;
  }
  for (const o of verdict.over) {
    process.stderr.write(
      `OVER BUDGET  ${o.path} grew from ${o.before} to ${o.now} bytes and is over the ${o.budget}-byte cap. ` +
        `Consolidate that growth — merge overlapping lines, drop what no longer holds, ` +
        `or move the section this change added into a file read on demand. ` +
        `Do not split a file this change did not grow.\n`,
    );
  }
  setOutput("prose_over_budget", String(verdict.over.length));
  return 1;
}

/**
 * `bsf scan-asset-hosts` — the hosts the repo's front end loads at runtime.
 *
 * Each is a sandbox dependency with `"stand_in": "stub"`. They do not go in
 * `egress`: the sandbox is hermetic so that a CDN being down cannot change
 * what the factory concludes. Miss one and the page renders blank, and every
 * screenshot the factory attaches is a picture of nothing.
 */
function scanAssetHostsCommand(args: Args): number {
  const root = typeof args["root"] === "string" ? args["root"] : process.cwd();
  const scan = scanAssetHosts(root);
  if (args["why"] === true || args["why"] === "true") {
    for (const h of scan.hosts) process.stdout.write(`${h}\t${scan.where[h] ?? ""}\n`);
  } else {
    for (const h of scan.hosts) process.stdout.write(`${h}\n`);
  }
  process.stderr.write(`${scan.hosts.length} host(s) across ${scan.filesRead} file(s)\n`);
  return 0;
}

/**
 * `bsf uninstall` — stop the factory running, keep everything it made.
 *
 * Prints the plan by default and changes nothing. `--apply` removes the files
 * from the checkout, deletes the whole `.factory/` folder on this computer
 * (tracked files and anything git never stored), and does the API work. The
 * caller commits the tracked deletions on a branch and opens a pull request,
 * because the workflows sit under protected paths and taking them out is a
 * change a person should see. After that pull request merges, this checkout
 * can get the folder back by switching to the old commit; pull, and delete
 * the folder again if it is there.
 */
/**
 * `bsf brainstorm WORK_ITEM` — the conversation so far, as prose. Spec and
 * triage read it: what the person agreed to beats anything inferred from the
 * issue text.
 */
async function brainstormCommand(id: string | undefined, args: Args): Promise<number> {
  if (id === undefined) die("usage: bsf brainstorm WORK_ITEM [--out PATH]");
  const text = renderBrainstorm(await readBrainstorm(new GitHub({ repo: requireRepo() }), id));
  const out = args["out"];
  if (typeof out === "string") {
    mkdirSync(dirname(out), { recursive: true });
    writeFileSync(out, `${text}\n`);
  } else {
    process.stdout.write(`${text}\n`);
  }
  return 0;
}

/** `bsf talk run --issue N`: the conversation, as factory-talk runs it. */
async function talkCommand(second: string | undefined, args: Args): Promise<number> {
  const issue = Number(typeof args["issue"] === "string" ? args["issue"] : "");
  if (second !== "run" || !Number.isInteger(issue) || issue <= 0) die("usage: bsf talk run --issue N");
  const apiKey = process.env["ANTHROPIC_API_KEY"] ?? "";
  if (apiKey === "") die("ANTHROPIC_API_KEY is not set, so the conversation cannot be held");
  const cfg = await factoryConfig();
  const { talkRun } = await import("./commands/talk-run.js");
  const server = process.env["GITHUB_SERVER_URL"] ?? "https://github.com";
  const actionsRun = Number(process.env["GITHUB_RUN_ID"] ?? "") || Date.now();
  const repo = requireRepo();
  // A conversation can outlast a token's hour, so with the App's key it mints
  // its own. The key leaves the environment at once: nothing this process
  // starts inherits it.
  const clientId = process.env["FACTORY_APP_CLIENT_ID"] ?? "";
  const appKey = process.env["FACTORY_APP_PRIVATE_KEY"] ?? "";
  delete process.env["FACTORY_APP_PRIVATE_KEY"];
  let gh = new GitHub({ repo });
  if (clientId !== "" && appKey !== "") {
    const { mintInstallationToken, tokenSource } = await import("./lib/app-token.js");
    gh = new GitHub({ repo, tokenFrom: tokenSource(() => mintInstallationToken(clientId, appKey, repo, { contents: "write", issues: "write", actions: "write", pull_requests: "read" })) });
  }
  const report = await talkRun({
    gh,
    policy: await loadPolicy(new DiskLoader(process.cwd())),
    settings: cfg,
    budget: budgetLimits(cfg),
    issue,
    eventName: process.env["GITHUB_EVENT_NAME"] ?? "workflow_dispatch",
    root: process.cwd(),
    apiKey,
    actionsRun,
    attempt: Number(process.env["GITHUB_RUN_ATTEMPT"] ?? "1") || 1,
    runUrl: process.env["GITHUB_RUN_ID"] === undefined ? null : `${server}/${repo}/actions/runs/${actionsRun}`,
    log: (l) => void process.stdout.write(`${new Date().toISOString()} ${l}\n`),
  });
  process.stdout.write(`${report.kind}: ${report.why} ($${report.spentUsd.toFixed(4)})\n`);
  summary(`### Conversation on #${issue}\n\n${report.kind}: ${report.why}\n\nModel cost: $${report.spentUsd.toFixed(4)}\n`);
  return report.kind === "failed" ? 1 : 0;
}

/**
 * `bsf live start|serve|stop`: the progress reporter beside a role's agent.
 *
 * It only shows; it never decides. So nothing here fails the job: a reporter
 * that cannot start or publish says so in the log and the role runs as before.
 *
 *   start  --role R [--work-item WI] [--cap-credits N] [--attempt N] [--pr N]
 *          reads FACTORY_APP_CLIENT_ID and FACTORY_APP_PRIVATE_KEY from its own
 *          step's environment and hands the key to `serve` on stdin
 *   serve  the loop (started by start, detached)
 *   stop   [--outcome success|neutral] the final line, the conclusion, and the
 *          step summary
 */
async function liveCommand(second: string | undefined, args: Args): Promise<number> {
  const pjoin = join;
  const { existsSync: exists, mkdirSync: mkdir, readFileSync: read, writeFileSync: write, rmSync: rm, openSync, readSync, closeSync, statSync, appendFileSync } = await import("node:fs");
  const dir = pjoin(process.env["RUNNER_TEMP"] ?? "/tmp", "bsf-live");
  const pidFile = pjoin(dir, "serve.pid");
  const stateFile = pjoin(dir, "state.json");
  const stopFile = pjoin(dir, "stop");
  const doneFile = pjoin(dir, "done");
  const say = (l: string): void => void process.stdout.write(`${l}\n`);
  if (second === "stop") {
    const outcome = args["outcome"] === "success" || args["outcome"] === "neutral" ? String(args["outcome"]) : "";
    if (!exists(pidFile)) {
      say("the live reporter was not running");
      return 0;
    }
    write(stopFile, outcome);
    for (let i = 0; i < 120 && !exists(doneFile); i++) await new Promise((r) => setTimeout(r, 250));
    if (!exists(doneFile)) {
      try {
        process.kill(Number(read(pidFile, "utf8").trim()), "SIGTERM");
      } catch {
        /* gone */
      }
      say("the live reporter did not finish in time; stopped it");
    }
    const summaryPath = process.env["GITHUB_STEP_SUMMARY"];
    if (summaryPath !== undefined && exists(stateFile)) {
      const { stepSummary } = await import("./commands/live.js");
      appendFileSync(summaryPath, stepSummary(JSON.parse(read(stateFile, "utf8")) as import("./commands/live.js").LiveState, new Date()));
    }
    return 0;
  }
  if (second === "serve") {
    const live = await import("./commands/live.js");
    const { mintInstallationToken, tokenSource } = await import("./lib/app-token.js");
    const key = await new Promise<string>((resolve) => {
      let text = "";
      process.stdin.setEncoding("utf8");
      process.stdin.on("data", (d: string) => (text += d));
      process.stdin.on("end", () => resolve(text));
    });
    const repo = requireRepo();
    const clientId = process.env["FACTORY_APP_CLIENT_ID"] ?? "";
    const token = tokenSource(() => mintInstallationToken(clientId, key, repo, { checks: "write", issues: "write" }));
    const gh = async (): Promise<GitHub> => new GitHub({ repo, token: await token() });
    const role = String(args["role"]);
    const workItem = typeof args["work-item"] === "string" && args["work-item"] !== "" ? args["work-item"] : null;
    const pr = typeof args["pr"] === "string" && /^\d+$/.test(args["pr"]) ? Number(args["pr"]) : null;
    let sha = live.liveCommit(process.env, (p) => read(p, "utf8"));
    if (pr !== null) sha = (await (await gh()).get<{ head: { sha: string } }>(`repos/${repo}/pulls/${pr}`).catch(ifBroken("the pull request's head commit", null, "The commit from the job's environment is used.")))?.head.sha ?? sha;
    // The reporter starts before the work item is fetched, so the issue is
    // looked up when it is first needed.
    const { issueOfWorkItem } = await import("./commands/brainstorm.js");
    let issue: number | null = null;
    const issueNow = (): number | null => {
      if (issue !== null || workItem === null) return issue;
      try {
        issue = issueOfWorkItem(JSON.parse(read("/tmp/gh-aw/agent/bsf/work-item.json", "utf8")) as Parameters<typeof issueOfWorkItem>[0]);
      } catch {
        issue = null;
      }
      return issue;
    };
    const { liveDir, PHASES_FILE } = await import("./lib/live-phase.js");
    const phasesPath = pjoin(liveDir(), PHASES_FILE);
    let redactValues: string[] = [];
    try {
      redactValues = JSON.parse(read(pjoin(process.env["RUNNER_TEMP"] ?? "/tmp", "bsf-app", "redact.json"), "utf8")) as string[];
    } catch {
      /* no sandbox in this step */
    }
    const stdio = "/tmp/gh-aw/agent-stdio.log";
    const usage = (await import("./lib/awf-cost.js")).AWF_USAGE_LOG;
    const capCredits = typeof args["cap-credits"] === "string" ? Number(args["cap-credits"]) : NaN;
    const server = process.env["GITHUB_SERVER_URL"] ?? "https://github.com";
    const runId = process.env["GITHUB_RUN_ID"];
    // The steps the status line lists come from the plan that runs this pipeline.
    const { rolesInOrder } = await import("./commands/run-plan.js");
    const planNow = (): readonly string[] | null => {
      try {
        const doc = JSON.parse(read("/tmp/gh-aw/agent/bsf/work-item.json", "utf8")) as { pipeline?: unknown };
        return typeof doc.pipeline === "string" ? rolesInOrder(doc.pipeline) : null;
      } catch {
        return null;
      }
    };
    const reporter = new live.LiveReporter(
      {
        readLog: (offset) => {
          if (!exists(stdio)) return { text: "", offset };
          const size = statSync(stdio).size;
          if (size <= offset) return { text: "", offset: size < offset ? 0 : offset };
          const fd = openSync(stdio, "r");
          const len = Math.min(size - offset, 4 * 1024 * 1024);
          const buf = Buffer.alloc(len);
          readSync(fd, buf, 0, len, offset);
          closeSync(fd);
          // Only whole lines: the rest is read next time.
          const text = buf.toString("utf8");
          const cut = text.lastIndexOf("\n");
          return cut < 0 ? { text: "", offset } : { text: text.slice(0, cut + 1), offset: offset + Buffer.byteLength(text.slice(0, cut + 1)) };
        },
        readUsage: () => (exists(usage) ? read(usage, "utf8") : ""),
        // The agent reads this file, and every bsf command it runs prints its limit from it.
        writeLimits: (spentUsd, capUsd) => {
          // If the agent's folder is not there, nothing reads the limit, and nothing is lost.
          void import("./lib/agent-limits.js")
            .then((m) => m.writeLimits({ cap_usd: capUsd, spent_usd: spentUsd, at: new Date().toISOString() }))
            .catch(() => {});
        },
        readPhases: (offset) => {
          if (!exists(phasesPath)) return { text: "", offset };
          const all = read(phasesPath, "utf8");
          return { text: all.slice(offset), offset: all.length };
        },
        createCheck: async (title, summary) =>
          (
            await (await gh()).send<{ id: number }>("POST", `repos/${repo}/check-runs`, {
              name: `${live.LIVE_CHECK_PREFIX}${role}`,
              head_sha: sha,
              status: "in_progress",
              ...(runId === undefined ? {} : { details_url: `${server}/${repo}/actions/runs/${runId}`, external_id: `${runId}:${role}` }),
              output: { title, summary },
            })
          ).id,
        updateCheck: async (id, title, summary, conclusion) => {
          await (await gh()).send("PATCH", `repos/${repo}/check-runs/${id}`, {
            output: { title, summary },
            ...(conclusion === undefined ? {} : { status: "completed", conclusion }),
          });
        },
        ...(workItem === null
          ? {}
          : {
              upsertComment: async (id: number | null, body: string) => {
                const issue = issueNow();
                if (issue === null) return null;
                const client = await gh();
                if (id !== null) {
                  await client.send("PATCH", `repos/${repo}/issues/comments/${id}`, { body });
                  return id;
                }
                const mark = live.STATUS_MARK(workItem ?? "");
                const existing = (await client.get<{ id: number; body?: string }[]>(`repos/${repo}/issues/${issue}/comments?per_page=100`).catch(ifBroken("the comments on the issue", [], "A second status comment may be posted."))).find((c) =>
                  (c.body ?? "").startsWith(mark),
                );
                if (existing !== undefined) {
                  await client.send("PATCH", `repos/${repo}/issues/comments/${existing.id}`, { body });
                  return existing.id;
                }
                return (await client.send<{ id: number }>("POST", `repos/${repo}/issues/${issue}/comments`, { body })).id;
              },
            }),
        now: () => new Date(),
        log: say,
      },
      {
        role,
        workItem,
        capUsd: Number.isFinite(capCredits) ? capCredits / 100 : null,
        attempt: typeof args["attempt"] === "string" ? Math.max(1, Number(args["attempt"]) || 1) : 1,
        redactValues,
        plan: planNow,
        links: {
          ...(runId === undefined ? {} : { run: `${server}/${repo}/actions/runs/${runId}` }),
          ...(process.env["BSF_DASHBOARD_URL"] === undefined || workItem === null ? {} : { dashboard: `${process.env["BSF_DASHBOARD_URL"]}/request?id=${workItem}` }),
        },
      },
    );
    write(pidFile, String(process.pid));
    say(`reporting ${role} on ${sha.slice(0, 8)}`);
    // The pull request says the step is running, once at the start and once
    // at the end, through its own token: one that cannot edit pull requests
    // only loses this line.
    const prBody = async (line: string | null): Promise<void> => {
      if (pr === null) return;
      try {
        const client = new GitHub({ repo, token: await mintInstallationToken(clientId, key, repo, { pull_requests: "write" }).then((t) => t.token) });
        const now = await client.get<{ body: string | null }>(`repos/${repo}/pulls/${pr}`);
        const next = live.withProgressLine(now.body ?? "", line);
        if (next !== (now.body ?? "")) await client.send("PATCH", `repos/${repo}/pulls/${pr}`, { body: next });
      } catch (e) {
        say(`the pull request's progress line was not written: ${e instanceof Error ? e.message : String(e)}`);
      }
    };
    let linked = false;
    for (;;) {
      await reporter.tick().catch((e: unknown) => say(`not published: ${e instanceof Error ? e.message : String(e)}`));
      if (!linked && reporter.check !== null) {
        linked = true;
        if (workItem !== null) {
          const { recordLiveProgress } = await import("./commands/run-lifecycle.js");
          // Once: the dashboard and `bsf watch` find the check from the live
          // record. The record is on the data ref, so this one write has its
          // own short-lived contents token; the reporter's own token keeps to
          // checks and issues. (Without it the link was never written.)
          await (async () => {
            const writer = new GitHub({ repo, token: (await mintInstallationToken(clientId, key, repo, { contents: "write" })).token });
            await recordLiveProgress(writer, workItem, { check_id: reporter.check as number, sha, role });
          })().catch((e: unknown) => say(`the live record was not linked to the check: ${e instanceof Error ? e.message : String(e)}`));
        }
        const checkUrl = `${server}/${repo}/pull/${pr ?? 0}/checks?check_run_id=${reporter.check}`;
        await prBody(`The ${role} is working on this now. [Follow it live](${checkUrl}).`);
      }
      write(stateFile, JSON.stringify(reporter.current));
      if (exists(stopFile)) {
        const outcome = read(stopFile, "utf8").trim();
        if (linked) await prBody(null);
        try {
          const final = await reporter.finish(outcome === "success" || outcome === "neutral" ? outcome : undefined);
          write(stateFile, JSON.stringify(final));
          // The whole feed, kept: the run's page shows it after the run ends.
          if (runId !== undefined) {
            await (async () => {
              const writer = new GitHub({ repo, token: (await mintInstallationToken(clientId, key, repo, { contents: "write" })).token });
              const { FactoryStore, json } = await import("./lib/store.js");
              const store = new FactoryStore(writer);
              const actionsRun = Number(runId);
              const taken = await store.data.list(live.activityDir(actionsRun)).catch(() => [] as readonly string[]);
              const doc = live.activityDoc(final, { actionsRun, checkId: reporter.check, runUrl: `${server}/${repo}/actions/runs/${runId}`, now: new Date() });
              await store.put([{ path: live.activityPath(actionsRun, final.role, final.attempt, taken), content: json(doc) }], `activity: ${final.role} of run ${runId}`);
            })().catch((e: unknown) => say(`the activity was not kept: ${e instanceof Error ? e.message : String(e)}`));
          }
        } catch (e) {
          say(`the final update was not published: ${e instanceof Error ? e.message : String(e)}`);
        }
        write(doneFile, "1");
        return 0;
      }
      await new Promise((r) => setTimeout(r, 5000));
    }
  }
  if (second !== "start") die("usage: bsf live start --role R [--work-item WI] [--cap-credits N] [--attempt N] [--pr N] | bsf live stop [--outcome success|neutral]");
  const key = process.env["FACTORY_APP_PRIVATE_KEY"] ?? "";
  if (key === "" || (process.env["FACTORY_APP_CLIENT_ID"] ?? "") === "" || typeof args["role"] !== "string") {
    // No quiet carry-on: a run without its live reporter shows nobody what it is doing, and nobody would know why.
    die("the live reporter cannot start: it needs --role, FACTORY_APP_CLIENT_ID and FACTORY_APP_PRIVATE_KEY, and at least one is missing. The live reporter is how a person watches a run, so this step must be given all three.");
  }
  mkdir(dir, { recursive: true });
  for (const f of [pidFile, stopFile, doneFile, stateFile]) rm(f, { force: true });
  const { spawn } = await import("node:child_process");
  const out = openSync(pjoin(dir, "serve.log"), "a");
  const pass = ["role", "work-item", "cap-credits", "attempt", "pr"].flatMap((k) => (typeof args[k] === "string" && args[k] !== "" ? [`--${k}`, String(args[k])] : []));
  const env = { ...process.env };
  delete env["FACTORY_APP_PRIVATE_KEY"];
  const child = spawn(process.execPath, [process.argv[1]!, "live", "serve", ...pass], { detached: true, stdio: ["pipe", out, out], env });
  child.stdin?.end(key);
  child.unref();
  for (let i = 0; i < 60; i++) {
    await new Promise((r) => setTimeout(r, 250));
    if (exists(pidFile)) {
      say(`the live reporter is up for ${String(args["role"])} (log: ${pjoin(dir, "serve.log")})`);
      return 0;
    }
  }
  say(`the live reporter did not start; its log is at ${pjoin(dir, "serve.log")}`);
  return 0;
}

/** `bsf watch ISSUE|wi_...|RUN_ID [--repo R] [--once]`: follow a request in the terminal until its PR is ready or it is over. */
async function watchCommand(target: string | undefined, args: Args): Promise<number> {
  if (target === undefined || target === "") die("usage: bsf watch ISSUE|wi_...|RUN_ID [--repo owner/name] [--once]");
  const { watch, standingOf } = await import("./commands/live.js");
  const { FactoryStore, livePath, workItemPath } = await import("./lib/store.js");
  const { resolveRepo } = await import("./commands/post-comment.js");
  // From a person's checkout there is no GITHUB_REPOSITORY: the origin says which repo.
  const repo = resolveRepo(typeof args["repo"] === "string" ? args["repo"] : undefined);
  if (repo === null) die("could not tell which repository: pass --repo owner/name");
  // The records come over git, which GitHub's request limit does not count: a
  // watch left open for hours would otherwise spend the person's own limit.
  const gh = new GitHub({ repo, ...(process.env["BSF_DATA_OVER_GIT"] === "0" ? {} : { gitRemote: `https://github.com/${repo}.git` }) });
  const store = new FactoryStore(gh);
  type Rec = { step: string; phase?: string | null; progress?: { check_id: number }; actions_run?: number; work_item?: string };
  const { handoffPath } = await import("./commands/run-lifecycle.js");
  type Check = import("./commands/live.js").PullCheck;
  // Asked with the last answer's ETag: an unchanged one costs none of the person's requests.
  const answers = new Map<string, { etag?: string | undefined; body: unknown }>();
  const cached = async <T>(path: string): Promise<T> => {
    const last = answers.get(path);
    const r = await gh.getConditional<T>(path, last?.etag);
    if (r.status === 304 && last !== undefined) return last.body as T;
    if (r.status !== 200 || r.body === undefined) throw new Error(`GitHub answered ${r.status} for ${path}`);
    answers.set(path, { etag: r.etag, body: r.body });
    return r.body;
  };
  // Where the request is, and the pull request it waits on.
  const where = async () => {
    const ledger = await store.ledger(new Date().toISOString());
    const entry = ledger.open.find((o) => o.work_item === found) ?? [...ledger.recent].reverse().find((r) => r.work_item === found);
    const pr = entry?.pr ?? null;
    const status = entry?.status ?? "queued";
    const pull = pr === null ? null : await cached<{ draft: boolean; state: string; merged: boolean; head: { sha: string } }>(`repos/${gh.repo}/pulls/${pr}`);
    return { status, pr, pull };
  };
  const checksOn = async (sha: string): Promise<Check[]> => {
    const all: Check[] = [];
    for (let page = 1; page <= 5; page++) {
      const r = await cached<{ total_count: number; check_runs: Check[] }>(`repos/${gh.repo}/commits/${sha}/check-runs?per_page=100&page=${page}`);
      all.push(...r.check_runs);
      if (r.check_runs.length === 0 || all.length >= r.total_count) break;
    }
    return all;
  };
  const waitsOnChecks = (at: Awaited<ReturnType<typeof where>>): boolean => at.pull?.state === "open" && (at.status === "in_review" || at.status === "escalated");
  const latestRun = async (): Promise<string | undefined> => (await store.get<{ runs?: string[] }>(workItemPath(found), "work-item").catch(ifBroken("the request's record", null, "No run is shown for it.")))?.runs?.at(-1);
  const findItem = async (): Promise<string | null> => {
    if (target.startsWith("wi_")) return target;
    const n = Number(target.replace(/^#/, ""));
    if (!Number.isInteger(n) || n <= 0) return null;
    const ledger = await store.ledger(new Date().toISOString());
    const byIssue = ledger.open.find((o) => o.source_ref === `#${n}`);
    if (byIssue !== undefined) return byIssue.work_item;
    // Not an open issue's number: an Actions run id, or a finished request.
    for (const p of (await store.data.list("live/").catch(ifBroken("the list of live runs", [] as readonly string[], "The run is not found by number."))).filter((x) => x.endsWith(".json"))) {
      const rec = await store.data.readJson<Rec>(p).catch(ifBroken("a live run's record", null, "That run is skipped."));
      if (rec?.actions_run === n && rec.work_item !== undefined) return rec.work_item;
    }
    for (const r of [...ledger.recent].reverse()) {
      const doc = await store.data.readJson<{ source?: { ref?: string } }>(workItemPath(r.work_item)).catch(ifBroken("a request's record", null, "That request is skipped."));
      if (doc?.source?.ref === `#${n}`) return r.work_item;
    }
    return null;
  };
  // A request filed a moment ago has no work item until intake has run.
  let item = await findItem();
  for (let i = 0; item === null && i < 24 && args["once"] !== true; i++) {
    if (i === 0) process.stdout.write(`== Waiting for the factory to pick up ${target}\n`);
    await new Promise((r) => setTimeout(r, 5_000));
    item = await findItem();
  }
  if (item === null) die(`no request matches ${target} in ${repo}`);
  const found = item;
  return watch(
    {
      liveRecord: async () => {
        const run = await latestRun();
        // A run parked on the gates has finished its own steps: what is
        // happening now is on the pull request's checks.
        if (run === undefined || (await store.data.read(handoffPath(run))) !== null) return null;
        return store.get<Rec>(livePath(run), "live").catch(ifBroken("the run's live record", null, "No live state is shown."));
      },
      pullChecks: async () => {
        const at = await where();
        return waitsOnChecks(at) ? checksOn(at.pull!.head.sha) : [];
      },
      check: (id) => gh.get(`repos/${gh.repo}/check-runs/${id}`),
      conversation: async () => {
        const item = await store.get<{ source?: { ref?: string | null }; pipeline?: string }>(workItemPath(found), "work-item").catch(ifBroken("the request's record", null, "No conversation is shown."));
        const n = /^#(\d+)$/.exec(item?.source?.ref ?? "")?.[1];
        if (n === undefined || item?.pipeline !== "product_work") return [];
        const { conversationFeed } = await import("./commands/talk-feed.js");
        return conversationFeed(await gh.get<import("./commands/talk-feed.js").FeedComment[]>(`repos/${gh.repo}/issues/${n}/comments?per_page=100`));
      },
      standing: async () => {
        const at = await where();
        if (!waitsOnChecks(at)) return standingOf(at);
        const run = await latestRun();
        const parked = run !== undefined && (await store.data.read(handoffPath(run))) !== null;
        return standingOf({ ...at, parked, checks: await checksOn(at.pull!.head.sha) });
      },
      print: (l) => void process.stdout.write(`${l}\n`),
      sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
    },
    { once: args["once"] === true },
  );
}

async function uninstallCommand(args: Args): Promise<number> {
  const root = typeof args["root"] === "string" ? args["root"] : process.cwd();
  const gh = new GitHub({ repo: requireRepo() });
  const branch = typeof args["branch"] === "string" ? args["branch"] : await gh.defaultBranch();

  const { execFileSync } = await import("node:child_process");
  const tracked = execFileSync("git", ["-C", root, "ls-files"], { encoding: "utf8" })
    .split("\n")
    .filter((l: string) => l !== "");
  // Find the hooks before anything is deleted, for every agent that has one.
  // A settings file that cannot be read is left alone: uninstall still has the
  // rest of the factory to remove.
  const agents = await import("./commands/local-hook-agents.js");
  const hookEnv = agents.realEnv();
  const hooked = agents.installedAgents(hookEnv, root);
  const plan = await planUninstall({
    gh,
    branch,
    root,
    files: tracked,
    localHook: hooked.length > 0,
    localHookAgents: hooked.map((a) => agents.AGENT_LABEL[a]),
    ...(args["purge-data"] === true ? { purgeData: true } : {}),
  });

  const apply = args["apply"] === true;
  if (apply) {
    // Workflows and issue forms live outside the folder.
    // The folder itself is removed as a directory so untracked files go with
    // the tracked ones.
    for (const f of plan.files) {
      if (f === LOCAL_FACTORY_DIR || f.startsWith(`${LOCAL_FACTORY_DIR}/`)) continue;
      rmSync(join(root, f), { force: true, recursive: true });
    }
    for (const r of plan.rewrites) {
      if (r.text === null) rmSync(join(root, r.path), { force: true });
      else writeFileSync(join(root, r.path), r.text);
    }
    const removed = removeLocalFactory(root);
    if (removed !== null) process.stdout.write(`removed ${LOCAL_FACTORY_DIR}/ on this computer\n`);
    for (const r of agents.uninstallAll(hookEnv, root)) {
      if (r.changed) process.stdout.write(`${r.note}\n`);
    }
    // Before the branches: git will not delete a branch a worktree has out.
    const trees = removeFactoryWorktrees(root);
    for (const path of trees.removed) process.stdout.write(`removed git worktree ${path}\n`);
    for (const k of trees.kept) process.stdout.write(`kept git worktree ${k.path}: ${k.why}. Commit or discard what is in it, then run \`git worktree remove\` on it.\n`);
    const branches = removeLocalFactoryBranches(root);
    for (const name of branches.deletedLocal) process.stdout.write(`removed local branch ${name}\n`);
    for (const name of branches.deletedTracking) process.stdout.write(`removed local bookmark ${name}\n`);
    const done = await applyUninstall(gh, branch, plan);
    for (const d of done) process.stdout.write(`${d}\n`);
  }
  process.stdout.write(`${formatPlan(plan, apply)}\n`);
  if (!apply) {
    process.stdout.write("\nNothing was changed. Run again with --apply to do it.\n");
  } else {
    process.stdout.write(
      "\nThe .factory/ folder is deleted on this computer, including files that were never committed. " +
        "The tracked deletions are not committed yet. Commit them on a branch and open a pull request: " +
        "they are under protected paths, so removing them is a change someone should see. After that " +
        "pull request merges, pull the default branch here. If .factory/ came back with the old commit, delete it again. " +
        "If you are still on a factory/ branch, switch to the default branch and delete that branch with git branch -D.\n",
    );
  }
  return 0;
}

async function auditCommand(args: Args): Promise<number> {
  const gh = new GitHub({ repo: requireRepo() });
  const inActions = process.env["GITHUB_ACTIONS"] === "true";
  // After a gates run finishes: audit the merge it lets settle, if its head was merged.
  let commit = typeof args["commit"] === "string" ? args["commit"] : headSha();
  const gatesHead = typeof args["gates-head"] === "string" ? args["gates-head"] : null;
  if (gatesHead !== null) {
    const merged = await mergedPrsForHead(gh, gatesHead);
    if (merged.length === 0) {
      process.stdout.write(`${gatesHead.slice(0, 8)} is not the head of a merged pull request; nothing to audit\n`);
      return 0;
    }
    commit = merged[0]!.merge_commit_sha!;
  }
  const report = await runAuditCommand({
    gh,
    commit,
    root: process.cwd(),
    configuredAppLogins: appLogins(),
    ...(inActions && gatesHead === null ? { settleMs: 20 * 60_000 } : {}),
  });
  for (const c of report.checked) process.stdout.write(`checked: ${c}\n`);
  const { blocking, cannotCheckLocally } = auditVerdict(report.findings, process.env["GITHUB_ACTIONS"] !== "true");
  // Everything is reported; only a finding that means something really got
  // past the gates fails the run. A check that has not concluded, and a
  // lookup GitHub had not caught up with, are both normal.
  for (const f of report.findings) {
    if (cannotCheckLocally.includes(f)) continue;
    const out = blocking.includes(f) ? process.stderr : process.stdout;
    out.write(`${f.kind}: ${f.detail}\n`);
  }
  if (cannotCheckLocally.length > 0) {
    process.stdout.write("can't check locally (the factory-audit workflow checks these after a merge):\n");
    for (const f of cannotCheckLocally) process.stdout.write(`  ${f.kind}: ${f.detail}\n`);
  }
  setOutput("findings", String(blocking.length));
  const outcome = auditOutcome(report);
  setOutput("verdict", outcome.verdict);
  process.stdout.write(`${outcome.headline}${outcome.action === null ? "" : ` ${outcome.action}`}\n`);
  if (!inActions) return blocking.length === 0 ? 0 : 1;
  // In Actions the run is green whatever the verdict: red is kept for an
  // audit that could not run. The verdict goes where a person looks: a check
  // on the commit (neutral when it needs attention), the step summary, and
  // the factory's data, which the dashboard reads.
  const runUrl = `${process.env["GITHUB_SERVER_URL"] ?? "https://github.com"}/${gh.repo}/actions/runs/${process.env["GITHUB_RUN_ID"] ?? ""}`;
  const summary = [outcome.headline, outcome.action ?? "", ...report.findings.map((f) => `- ${f.kind}: ${f.detail}`)].filter((l) => l !== "").join("\n");
  await gh
    .send("POST", `repos/${gh.repo}/check-runs`, {
      name: "factory/audit",
      head_sha: commit,
      status: "completed",
      conclusion: outcome.verdict === "needs_attention" ? "neutral" : "success",
      details_url: runUrl,
      output: { title: outcome.headline, summary },
    })
    .catch((e: unknown) => process.stderr.write(`the audit check was not written: ${e instanceof Error ? e.message : String(e)}\n`));
  const record = {
    schema: "audit/1",
    commit,
    verdict: outcome.verdict,
    headline: outcome.headline,
    action: outcome.action,
    prs: report.prs ?? [],
    findings: report.findings,
    at: new Date().toISOString(),
    run_url: runUrl,
  };
  const { FactoryStore } = await import("./lib/store.js");
  await new FactoryStore(gh)
    .put([{ path: "audit.json", content: `${JSON.stringify(record, null, 2)}\n` }], `audit ${commit.slice(0, 8)}: ${outcome.verdict}`)
    .catch((e: unknown) => process.stderr.write(`the audit was not recorded: ${e instanceof Error ? e.message : String(e)}\n`));
  const summaryFile = process.env["GITHUB_STEP_SUMMARY"];
  if (summaryFile !== undefined) {
    appendFileSync(summaryFile, `### Audit of ${commit.slice(0, 8)}\n\n${outcome.headline}${outcome.action === null ? "" : `\n\n**What fixes it:** ${outcome.action}`}\n`);
  }
  return 0;
}

/**
 * `bsf models` — each role's model, from factory.yaml, as step outputs.
 *
 * The callers pass these into the role workflows as inputs. This replaced a
 * set of repository variables that the roles read and nothing ever set, so
 * every role would have started with an empty model. factory.yaml is the one
 * place a model is chosen; there is no second copy to keep in step.
 */
/**
 * `bsf practice add TEXT` — the CLI form of a `/practice` comment. Dispatching
 * factory-intake needs write access, so it is trusted by construction.
 */
async function recompilePrepareCommand(): Promise<number> {
  const { parseHosts, addAllowedHosts } = await import("./commands/recompile.js");
  const root = process.cwd();
  const domainsFile = join(root, ".factory/sandbox/research-domains.txt");
  const spec = join(root, ".github/workflows/factory-role-spec.md");
  if (!existsSync(domainsFile) || !existsSync(spec)) {
    process.stdout.write("nothing to apply: no research hosts, or no spec role\n");
    setOutput("changed", "false");
    return 0;
  }
  const { hosts, rejected } = parseHosts(readFileSync(domainsFile, "utf8"));
  for (const r of rejected) process.stderr.write(`ignored, not a hostname: ${r}\n`);
  const { text, added } = addAllowedHosts(readFileSync(spec, "utf8"), hosts);
  if (added.length > 0) writeFileSync(spec, text);
  process.stdout.write(added.length > 0 ? `spec may now research: ${added.join(", ")}\n` : "every research host is already allowed\n");
  setOutput("changed", String(added.length > 0));
  return 0;
}

async function practiceCommand(second: string | undefined, rest: readonly string[]): Promise<number> {
  const text = rest.join(" ").trim();
  if (second !== "add" || text === "") die('usage: bsf practice add "use longer, descriptive identifier names"');
  const gh = new GitHub({ repo: requireRepo() });
  await gh.dispatchWorkflow("factory-intake.yml", undefined, { title: `/practice ${text}` });
  process.stdout.write(
    `declared: ${text}\nThe factory will open a pull request adding it to the guardrail list, as a rule the code is checked against where a check can be written.\n`,
  );
  return 0;
}

/**
 * `bsf journeys look`: one uncovered page, or a line that says the list
 * already reaches every page that was found.
 *
 * A missing journey file is not a gap. Setup writes that file. The look
 * only notices a page that appeared after the list existed.
 *
 * second: the subcommand. Only `look` is accepted.
 */
async function journeysCommand(second: string | undefined): Promise<number> {
  if (second !== "look") die("usage: bsf journeys look");
  const { lookForGap, pagesSinceJourneyList, readJourneysFile } = await import("./commands/journeys.js");
  const gap = lookForGap(readJourneysFile(process.cwd()), pagesSinceJourneyList(process.cwd()));
  if (gap === null) {
    process.stdout.write("no new journey\n");
    setOutput("gap", "");
    return 0;
  }
  process.stdout.write(`gap: ${gap}\n`);
  setOutput("gap", gap);
  return 0;
}

/**
 * `bsf guardrails require-zero`: fail while any recorded count is above zero.
 *
 * file: the baselines file the clean step wrote. A missing file is a
 * failure, because an uncounted tree is not a clean one.
 */
function guardrailsRequireZero(file: string): number {
  if (!existsSync(file)) {
    process.stdout.write(`guardrail counts were not recorded at ${file}\n`);
    return 1;
  }
  const doc = JSON.parse(readFileSync(file, "utf8")) as { rules?: Record<string, { count?: number }> };
  const total = Object.values(doc.rules ?? {}).reduce((sum, rule) => sum + (typeof rule.count === "number" ? rule.count : 0), 0);
  if (total > 0) {
    process.stdout.write(`${total} violation(s) remain. Setup is not finished until the count is zero.\n`);
    return 1;
  }
  process.stdout.write("guardrail counts are zero\n");
  return 0;
}

/**
 * `bsf sandbox scratch --note TEXT` records an addition for this run only.
 * `--clear` deletes that record and prints the proof line. The recipe is
 * not opened.
 *
 * args: `--note` the sentence, or `--clear` to finish the run.
 */
async function scratchCommand(args: Args): Promise<number> {
  const { clearScratch, noteScratch } = await import("./commands/scratch.js");
  if (args["clear"] === true) {
    const cleared = clearScratch(process.cwd());
    process.stdout.write(`${cleared.proof}\n`);
    return 0;
  }
  const note = typeof args["note"] === "string" ? args["note"] : "";
  if (note === "") die('usage: bsf sandbox scratch --note "what this run added" | bsf sandbox scratch --clear');
  noteScratch(process.cwd(), note, nowIso());
  process.stdout.write("noted for this run only\n");
  return 0;
}

async function sandboxCommandCli(second: string | undefined, args: Args, third?: string, fourth?: string): Promise<number> {
  if (second === "scratch") return scratchCommand(args);
  if (second === "start") {
    // --if-present: the gates run on every PR, including those opened before
    // setup has frozen a sandbox. There the tests gate decides (the repo's
    // own test check, or a failure saying setup has not finished); starting
    // nothing is not itself an error.
    if (args["if-present"] === true && loadManifest(process.cwd()).kind === "missing") {
      process.stdout.write("no sandbox yet: setup has not frozen one in this checkout\n");
      setOutput("tier", "none");
      return 0;
    }
    // --skip-if-test-check: the tests gate reads the repo's own CI test check
    // for this commit when factory.yaml names one, so installing, building and
    // starting services up front is work the gate usually throws away. The
    // gate starts the sandbox itself if that check never reports.
    if (args["skip-if-test-check"] === true) {
      const cfg = await factoryConfig();
      const check = cfg.existing_ci?.test_check ?? null;
      if (check !== null && check !== "") {
        process.stdout.write(`not started: the repo's own check "${check}" judges this commit, and the tests gate starts the sandbox only if it has to run the tests itself\n`);
        setOutput("tier", "none");
        return 0;
      }
    }
    const loaded = loadManifest(process.cwd());
    const alwaysHost = args["always-host"] === true;
    const host = loaded.kind === "ok" && (alwaysHost || servesOnHost(loaded.manifest, trustedRoot() ?? process.cwd()));
    const r = await startSandbox({
      root: process.cwd(),
      workspace: process.env["GITHUB_WORKSPACE"] ?? process.cwd(),
      ...(process.env["FACTORY_SANDBOX_ENV"] === undefined ? {} : { secretBlob: process.env["FACTORY_SANDBOX_ENV"] }),
      ...(args["serve"] === true && host ? { keepSecretsOffWorkspace: true } : {}),
    });
    process.stdout.write(
      `sandbox up: tier ${r.tier}; services ${r.services.join(", ") || "none"}; ` +
        `${r.envNames.length} variable(s) in ${r.envFile}\n`,
    );
    setOutput("tier", r.tier);
    const { livePhase } = await import("./lib/live-phase.js");
    livePhase(`Sandbox: ready (${r.tier})`);
    // --serve: a role that looks at the app. Where the sandbox needs the
    // runner (or --always-host is passed by the setup walkthrough), the app
    // runs here, with its services and stubs, and the agent finds the address
    // and minted session_file in app.json. Elsewhere the agent runs the app itself.
    setOutput("host_access", String(host));
    if (args["serve"] === true && loaded.kind === "ok" && host) {
      const workspace = process.env["GITHUB_WORKSPACE"] ?? process.cwd();
      const infoFile = typeof args["info-file"] === "string" ? args["info-file"] : "/tmp/gh-aw/agent/bsf/app.json";
      const served = await serveOnHost({
        manifest: loaded.manifest,
        workspace,
        env: r.resolvedEnv,
        infoFile,
        log: (l) => process.stdout.write(`${l}\n`),
      });
      setOutput("app_url", served.url ?? "");
      // Beside the app, a way for the agent to start it again with other
      // settings (`bsf sandbox restart --set`). It keeps the sandbox's
      // environment in memory on the runner, never where the agent can read it.
      if (served.url !== null) {
        const { spawnControl } = await import("./commands/sandbox-settings.js");
        const { readPortsRecord } = await import("./lib/ports.js");
        const chosen = readPortsRecord(readFileSync(infoFile, "utf8"));
        spawnControl({ workspace, infoFile, env: r.resolvedEnv, ...(chosen === null ? {} : { port: chosen.control }) });
      }
      // An app the manifest says to run that never answered is a failure of
      // this step, not a quiet note for the agent to trip over: the role
      // cannot verify anything without it (fix 1).
      // The builder is the exception (`--app-may-be-down`): the code it was
      // asked to repair may be what stops the app, and a builder that never
      // starts cannot repair it. It is told in app.json, with the log.
      if (served.appExpected && served.url === null) {
        process.stdout.write(`${served.failure ?? "the app did not start"}; the last lines of its log are in app.json\n`);
        return args["app-may-be-down"] === true ? 0 : 1;
      }
    }
    return 0;
  }
  if (second === "restart") {
    // `bsf sandbox restart [--set KEY=VALUE]... [--local]`: start the app again
    // with extra settings for one check. Values are never printed.
    const set: string[] = [];
    const argv = process.argv;
    for (let i = 0; i < argv.length - 1; i += 1) if (argv[i] === "--set") set.push(argv[i + 1] as string);
    const { askControl, controlUrl, checkSettings, restartApp } = await import("./commands/sandbox-settings.js");
    // The factory notes that the agent tried, so an answer of "this sandbox cannot do it" can be checked against it.
    if (args["local"] !== true) (await import("./lib/agent-abilities.js")).noteRestartAttempt();
    let report: { ok: boolean; message: string };
    if (args["local"] === true) {
      const loaded = loadManifest(process.cwd());
      if (loaded.kind !== "ok") {
        process.stderr.write("there is no usable sandbox here, so there is no app to start again\n");
        return 1;
      }
      const blob = process.env["FACTORY_SANDBOX_ENV"];
      const checked = checkSettings(loaded.manifest, set, blob);
      if (!checked.ok) {
        process.stderr.write(`not restarted: ${checked.problems.join("; ")}\n`);
        return 1;
      }
      const { sandboxEnv } = await import("./commands/sandbox.js");
      report = await restartApp({
        manifest: loaded.manifest,
        workspace: process.env["GITHUB_WORKSPACE"] ?? process.cwd(),
        env: sandboxEnv(loaded.manifest, blob).env,
        settings: checked.settings,
        ...(blob === undefined ? {} : { secretBlob: blob }),
      });
    } else {
      report = await askControl(controlUrl(), set);
    }
    (report.ok ? process.stdout : process.stderr).write(`${report.message}\n`);
    return report.ok ? 0 : 1;
  }
  if (second === "control") {
    // The runner's side of `restart`: started beside the app by `start --serve`.
    const loaded = loadManifest(process.cwd());
    if (loaded.kind !== "ok") die("no usable sandbox here");
    const { readFileSync: readSync } = await import("node:fs");
    const env = JSON.parse(readSync(0, "utf8")) as Record<string, string>;
    const { appLogHandler, controlHandler, editHandler, runHandler, serveControl, CONTROL_PORT } = await import("./commands/sandbox-settings.js");
    const workspace = typeof args["workspace"] === "string" ? args["workspace"] : process.cwd();
    const infoFile = typeof args["info-file"] === "string" ? args["info-file"] : "/tmp/gh-aw/agent/bsf/app.json";
    const blob = process.env["FACTORY_SANDBOX_ENV"];
    const { tmpdir: controlTmpdir } = await import("node:os");
    const logDir = join(process.env["RUNNER_TEMP"] ?? controlTmpdir(), "bsf-app");
    serveControl(
      typeof args["port"] === "string" ? Number(args["port"]) : CONTROL_PORT,
      controlHandler({ manifest: loaded.manifest, workspace, env, infoFile, ...(blob === undefined ? {} : { secretBlob: blob }) }),
      runHandler({ manifest: loaded.manifest, workspace, env, ...(blob === undefined ? {} : { secretBlob: blob }) }),
      appLogHandler(blob === undefined ? {} : { secretBlob: blob }),
      editHandler({ manifest: loaded.manifest, workspace, env, infoFile, logDir, ...(blob === undefined ? {} : { secretBlob: blob }) }),
    );
    return await new Promise<number>(() => undefined);
  }
  if (second === "edit") {
    // `bsf sandbox edit --label for_this_check|sandbox_is_wrong --why "..." [--set K=V]... [--secret-as K=SECRET]...`:
    // a free change to this run's own sandbox. Applies at once, for this run
    // only, and is recorded with its label and reason, never a value. A
    // sandbox_is_wrong edit is carried into the shared recipe once this run
    // ends: `bsf sandbox report` reads it back and starts an amendment.
    const set: string[] = [];
    const secretAs: string[] = [];
    const argv = process.argv;
    for (let i = 0; i < argv.length - 1; i += 1) {
      if (argv[i] === "--set") set.push(argv[i + 1] as string);
      if (argv[i] === "--secret-as") secretAs.push(argv[i + 1] as string);
    }
    const label = args["label"];
    const why = args["why"];
    if (label !== "for_this_check" && label !== "sandbox_is_wrong") die('usage: bsf sandbox edit --label for_this_check|sandbox_is_wrong --why "..." [--set K=V]... [--secret-as K=SECRET]...');
    if (typeof why !== "string" || why.trim() === "") die("--why is required: one line saying what needed this");
    const { askEdit, controlUrl } = await import("./commands/sandbox-settings.js");
    const report = await askEdit(controlUrl(), { label, why, set, secret_as: secretAs });
    (report.ok ? process.stdout : process.stderr).write(`${report.message}\n`);
    return report.ok ? 0 : 1;
  }
  if (second === "run") {
    // `bsf sandbox run test|build|coverage|check NAME`: one of the manifest's own
    // commands, run on the runner beside the app (open network), with secrets redacted.
    const wanted = third;
    const check = fourth;
    if (wanted !== "test" && wanted !== "build" && wanted !== "coverage" && wanted !== "check") die("usage: bsf sandbox run test|build|coverage|check NAME");
    if (wanted === "check" && check === undefined) die("usage: bsf sandbox run check NAME");
    const { askRun } = await import("./commands/sandbox-run.js");
    const { controlUrl } = await import("./commands/sandbox-settings.js");
    const report = await askRun(controlUrl(), wanted === "check" ? { name: "check", check: check as string } : { name: wanted });
    if (report.output !== "") process.stdout.write(report.output.endsWith("\n") ? report.output : `${report.output}\n`);
    (report.ok ? process.stdout : process.stderr).write(`${report.message}\n`);
    return report.ok ? 0 : (report.exitCode ?? 1) || 1;
  }
  if (second === "walkthrough-check") {
    const { walkthroughCheckCommand } = await import("./commands/sandbox-cli.js");
    return walkthroughCheckCommand(args, (line, err) => (err ? process.stderr : process.stdout).write(`${line}\n`));
  }
  if (second === "app-log") {
    // The end of the app's own log beside the walkthrough's evidence, with
    // every sandbox secret's value replaced: a 500 the page saw is
    // diagnosable from the boot's files, not only from the runner.
    const out = typeof args["out"] === "string" ? args["out"] : null;
    if (out === null) die("usage: bsf sandbox app-log --out FILE [--lines N]");
    const { appLogFor } = await import("./commands/sandbox.js");
    const { tmpdir } = await import("node:os");
    const lines =typeof args["lines"] === "string" ? Number(args["lines"]) : 300;
    let text = appLogFor(join(process.env["RUNNER_TEMP"] ?? tmpdir(), "bsf-app", "app.log"), process.env["FACTORY_SANDBOX_ENV"] ?? "", lines);
    if (text === null) {
      // Inside the agent's container the log is not on this disk: it is on the runner. Ask the runner's controller for it.
      const { askAppLog, controlUrl } = await import("./commands/sandbox-settings.js");
      text = await askAppLog(controlUrl(), lines);
    }
    if (text === null) {
      process.stdout.write("no app log on this runner\n");
      return 0;
    }
    mkdirSync(dirname(out), { recursive: true });
    writeFileSync(out, text);
    process.stdout.write(`wrote the last ${lines} line(s) of the app's log to ${out}, secrets redacted\n`);
    return 0;
  }
  if (second === "egress") {
    const { egressCommand } = await import("./commands/sandbox-cli.js");
    return egressCommand(args, (line, err) => (err ? process.stderr : process.stdout).write(`${line}\n`));
  }
  if (second === "browser") {
    const { browserCommand } = await import("./commands/browser-session.js");
    return browserCommand(third, args, (line, err) => (err ? process.stderr : process.stdout).write(`${line}\n`));
  }
  if (second === "ui-paths") {
    // `bsf sandbox ui-paths [--file PATH]`: record which files are the UI, so
    // the PR report needs a video only for changes to them.
    const file = typeof args["file"] === "string" ? args["file"] : ".factory/sandbox/manifest.json";
    if (!existsSync(file)) die(`${file} does not exist`);
    const { detectUiPaths } = await import("./lib/ui-paths.js");
    const manifest = JSON.parse(readFileSync(file, "utf8")) as Record<string, unknown>;
    const found = detectUiPaths(process.cwd());
    writeFileSync(file, `${JSON.stringify({ ...manifest, ui_paths: found }, null, 2)}\n`);
    process.stdout.write(`ui paths: ${found.length === 0 ? "none found" : found.join(", ")}\n`);
    return 0;
  }
  if (second === "secrets") {
    // `bsf sandbox secrets [--file PATH]`: refuse a recipe that pastes a
    // password into a value field. The file is not rewritten. A path stays
    // a path. The push does not run when this fails.
    const file = typeof args["file"] === "string" ? args["file"] : ".factory/sandbox/manifest.json";
    if (!existsSync(file)) die(`${file} does not exist`);
    const { pastedSecrets } = await import("./lib/placeholders.js");
    const parsed = JSON.parse(readFileSync(file, "utf8")) as { env?: unknown };
    const problems = pastedSecrets(Array.isArray(parsed.env) ? parsed.env : []);
    if (problems.length > 0) {
      for (const line of problems) process.stderr.write(`${line}\n`);
      return 1;
    }
    process.stdout.write("the recipe names secrets; it does not paste them\n");
    return 0;
  }
  if (second === "dry-run") {
    // `bsf sandbox dry-run`: do exactly what the checker does before its
    // agent starts (start the sandbox, serve the app on the host) and say
    // whether the app answered. Setup runs it so it cannot finish with a
    // sandbox the checker could not use.
    const loaded = loadManifest(process.cwd());
    if (loaded.kind !== "ok") {
      process.stdout.write("dry run: no usable sandbox manifest\n");
      return 1;
    }
    const workspace = process.env["GITHUB_WORKSPACE"] ?? process.cwd();
    const started = await startSandbox({
      root: process.cwd(),
      workspace,
      ...(process.env["FACTORY_SANDBOX_ENV"] === undefined ? {} : { secretBlob: process.env["FACTORY_SANDBOX_ENV"] }),
      keepSecretsOffWorkspace: needsHost(loaded.manifest),
    });
    const { mkdtempSync } = await import("node:fs");
    const { tmpdir } = await import("node:os");
    const served = await serveOnHost({
      manifest: loaded.manifest,
      workspace,
      env: started.resolvedEnv,
      infoFile: join(mkdtempSync(join(tmpdir(), "bsf-dry-")), "app.json"),
      log: (l) => process.stdout.write(`${l}\n`),
    });
    const { stopServing } = await import("./commands/sandbox.js");
    stopServing();
    if (served.appExpected && served.url === null) {
      process.stdout.write(`dry run failed: ${served.failure ?? "the app did not start"}\n`);
      return 1;
    }
    process.stdout.write(`dry run passed: ${served.url ?? "no app to serve"}\n`);
    return 0;
  }
  if (second === "report" && typeof args["trial"] === "string") {
    // `bsf sandbox report --trial PATH`: a trial's summary and where its time went.
    const { trialPhasesCommand } = await import("./commands/sandbox-cli.js");
    return trialPhasesCommand(args["trial"], (line, err) => (err ? process.stderr : process.stdout).write(`${line}\n`));
  }
  if (second === "report") {
    // `bsf sandbox report --from PATH [--work-item ID]`: what started an
    // amendment, from two sources. One: a role wrote PATH itself, saying in
    // words the sandbox could not exercise what its change needs. Two: this
    // same run made a free in-run edit labelled `sandbox_is_wrong` (`bsf
    // sandbox edit`) — every run would need the same fix, not just this one
    // — read back here from this job's own runner before it ends. Either
    // way this is the one way the sandbox changes after setup: it starts
    // factory-setup in amend mode, once per need, and the amendment arrives
    // as a PR a person reviews.
    const from = args["from"];
    if (typeof from !== "string") die("usage: bsf sandbox report --from PATH [--work-item ID]");
    const { inadequacyProblems } = await import("./commands/sandbox.js");
    type InadequacyReport = import("./commands/sandbox.js").InadequacyReport;
    let proseReport: InadequacyReport | null = null;
    if (existsSync(from)) {
      let report: unknown;
      try {
        report = JSON.parse(readFileSync(from, "utf8"));
      } catch (e) {
        die(`${from}: ${(e as Error).message}`);
      }
      const problems = inadequacyProblems(report);
      if (problems.length > 0) die(`the sandbox report was rejected:\n  - ${problems.join("\n  - ")}`);
      proseReport = report as InadequacyReport;
    }
    const { readEdits } = await import("./commands/sandbox-settings.js");
    const { reportsFromStep, recordReport, sweepReports } = await import("./commands/sandbox-reports.js");
    const { tmpdir: reportTmpdir } = await import("node:os");
    // The same directory `bsf sandbox control` records edits beside, on this job's own runner.
    const editLogDir = join(process.env["RUNNER_TEMP"] ?? reportTmpdir(), "bsf-app");
    // GITHUB_WORKFLOW is the running role's own declared name ("Builder", "Verifier (host access)", ...);
    // GitHub Actions sets it, so no compiled workflow needs a flag added just to say which role this is.
    const role = (process.env["GITHUB_WORKFLOW"] ?? "").toLowerCase().replace(/\s*\(host access\)\s*$/, "").trim() || "agent";
    const reports = reportsFromStep({ proseReport, edits: readEdits(editLogDir), role });
    if (reports.length === 0) {
      process.stdout.write("no sandbox report: the sandbox was enough for this step\n");
      return 0;
    }
    const gh = new GitHub({ repo: requireRepo() });
    const { FactoryStore } = await import("./lib/store.js");
    const store = new FactoryStore(gh);
    const now = nowIso();
    const workItem = typeof args["work-item"] === "string" ? args["work-item"] : undefined;
    for (const r of reports) await recordReport(store, r, workItem, now);
    const sweep = await sweepReports({ gh, store, ledger: await store.ledger(now), now, fits: async () => amendmentFits(gh, await factoryConfig()) });
    process.stdout.write(`${sweep.why}\n`);
    return 0;
  }
  if (second === "check") {
    const { sandboxCheck } = await import("./commands/sandbox-check.js");
    const checked = sandboxCheck({
      file: typeof args["file"] === "string" ? args["file"] : undefined,
      envNames: typeof args["env-names"] === "string" ? args["env-names"] : undefined,
    });
    if (checked.tier === undefined) {
      process.stderr.write(checked.problems[0] === "there is no sandbox manifest" ? "no sandbox manifest\n" : `invalid:\n  ${checked.problems.join("\n  ")}\n`);
      return 1;
    }
    if (!checked.ok && args["schema-only"] !== true) {
      process.stderr.write(`sandbox manifest failed pre-flight checks (${checked.problems.length}):\n  - ${checked.problems.join("\n  - ")}\n`);
      return 1;
    }
    process.stdout.write(`valid sandbox manifest, tier ${checked.tier}\n`);
    for (const n of checked.notes ?? []) process.stdout.write(`note: ${n}\n`);
    return 0;
  }
  if (second === "trial") {
    const candidate = args["candidate"];
    const out = args["out"];
    if (typeof candidate !== "string" || typeof out !== "string") die("usage: bsf sandbox trial --candidate PATH --out PATH [--until STAGE]");
    const { UNTIL_STAGES, untilProblem } = await import("./commands/sandbox.js");
    const untilRaw = typeof args["until"] === "string" ? args["until"].trim() : "";
    if (untilRaw !== "" && !(UNTIL_STAGES as readonly string[]).includes(untilRaw)) die(untilProblem(untilRaw));
    const until = untilRaw === "" ? undefined : (untilRaw as import("./commands/sandbox.js").UntilStage);
    let fakeKeys: readonly string[] | null = null;
    const repo = process.env["GITHUB_REPOSITORY"];
    if (repo !== undefined && repo !== "") {
      try {
        const { DataRefStore } = await import("./lib/dataref.js");
        const { GitHub } = await import("./lib/github.js");
        const { parseDecisions, DECISIONS_PATH } = await import("./commands/env-state.js");
        const text = await new DataRefStore(new GitHub({ repo })).read(DECISIONS_PATH);
        if (text !== null) fakeKeys = parseDecisions(JSON.parse(text)).fake;
      } catch { /* no decisions yet: the stand-in check stays off */ }
    }
    const r = await trialSandbox({
      manifestPath: candidate,
      workspace: process.env["GITHUB_WORKSPACE"] ?? process.cwd(),
      out,
      ...(process.env["FACTORY_SANDBOX_ENV"] === undefined ? {} : { secretBlob: process.env["FACTORY_SANDBOX_ENV"] }),
      fakeKeys,
      ...(until === undefined ? {} : { until }),
    });
    setOutput("reached", r.reached);
    setOutput("claimed", r.claimed);
    // Met: the tier claimed, and every dependency proven. Short of either,
    // the next round reads what failed and tries again.
    setOutput("met", String(trialMet(r)));
    if (args["require-met"] === true && !trialMet(r)) {
      const { bootDetail } = await import("./commands/setup-steps.js");
      process.stderr.write(`${bootDetail(r)}\n`);
      return 1;
    }
    // A trial that ran is a success even when it fell short: its report is
    // the output, and the next design round reads it.
    return 0;
  }
  if (second === "freeze") {
    const out = args["out"];
    // One comma-separated flag: the parser keeps only the last value of a
    // repeated one, which would have dropped every round but the last.
    const raw = args["rounds"];
    const rounds = (typeof raw === "string" ? raw.split(",") : [])
      .map((r) => r.trim().split(":"))
      .filter((p) => p.length === 2)
      .map(([candidate, trial]) => ({ candidate: candidate ?? "", trial: trial ?? "" }));
    if (typeof out !== "string" || rounds.length === 0) die("usage: bsf sandbox freeze --rounds CANDIDATE:TRIAL[,CANDIDATE:TRIAL...] --out PATH");
    const { manifest, chosen } = freezeManifest(rounds, nowIso());
    writeFileSync(out, `${JSON.stringify(manifest, null, 2)}\n`);
    process.stdout.write(`froze round ${chosen + 1} at tier ${String(manifest["tier"])} into ${out}\n`);
    setOutput("tier", String(manifest["tier"]));
    // 1-based, as the round artifacts are named.
    setOutput("chosen", String(chosen + 1));
    return 0;
  }
  if (second === "land") {
    // `bsf sandbox land --pr N --main PATH --candidate PATH`, with the
    // amendment request in AMEND: merge the amendment when it is safe to,
    // and verify again the changes that were stuck on the old sandbox.
    const pr = Number(args["pr"]);
    const mainPath = args["main"];
    const candidatePath = args["candidate"];
    if (!Number.isInteger(pr) || pr <= 0 || typeof candidatePath !== "string") {
      die("usage: bsf sandbox land --pr N --main PATH --candidate PATH");
    }
    const amendRaw = process.env["AMEND"] ?? "";
    if (amendRaw.trim() === "") {
      process.stdout.write("first setup: a person reviews it\n");
      return 0;
    }
    const candidate = loadManifestAt(candidatePath);
    if (candidate.kind !== "ok") die(`the amended manifest is not valid: ${candidate.kind}`);
    const main = typeof mainPath === "string" ? loadManifestAt(mainPath) : ({ kind: "missing" } as const);
    // Without the policy the sandbox's repairs are reviewed by a person, never merged by themselves.
    const policy = await loadPolicy(new DiskLoader(trustedRoot() ?? process.cwd())).catch(ifBroken("the repository's policy", null, "Sandbox repairs wait for a person to review them."));
    let amend: import("./commands/sandbox-land.js").AmendRequest;
    try {
      amend = JSON.parse(amendRaw) as import("./commands/sandbox-land.js").AmendRequest;
    } catch (e) {
      die(`AMEND is not JSON: ${(e as Error).message}`);
    }
    const gh = new GitHub({ repo: requireRepo() });
    const { FactoryStore } = await import("./lib/store.js");
    const { landAmendment } = await import("./commands/sandbox-land.js");
    const store = new FactoryStore(gh);
    const now = nowIso();
    const r = await landAmendment({
      gh,
      store,
      ledger: await store.ledger(now),
      pr,
      input: {
        ...(() => {
          const { sandboxSettings } = settingsLib;
          const root = trustedRoot() ?? process.cwd();
          let yaml: string | null = null;
          try {
            yaml = readFileSync(join(root, ".factory/definition/factory.yaml"), "utf8");
          } catch {
            yaml = null;
          }
          const s = sandboxSettings(yaml);
          return {
            mode: s.amendmentsAutoMerge && policy !== null ? (policy.sandbox_repairs ?? "automatic") : ("reviewed" as const),
            openNetwork: s.openNetwork,
            secretsGuard: s.secretsGuard,
          };
        })(),
        main: main.kind === "ok" ? main.manifest : null,
        candidate: candidate.manifest,
      },
      amend: { reports: Array.isArray(amend.reports) ? amend.reports : [] },
      verifyLabel: typeof args["verify-label"] === "string" ? args["verify-label"] : "factory:verify",
      now,
      log: (l) => process.stdout.write(`${l}\n`),
    });
    setOutput("merged", String(r.merged));
    return 0;
  }
  if (second === "release") {
    // `bsf sandbox release`, with AMEND: the amendment ended before any
    // trial, so its reports wait again and the attempt does not count.
    const amendRaw = process.env["AMEND"] ?? "";
    if (amendRaw.trim() === "") return 0;
    let keys: string[] = [];
    try {
      keys = ((JSON.parse(amendRaw) as { reports?: { key?: unknown }[] }).reports ?? [])
        .map((r) => r.key)
        .filter((k): k is string => typeof k === "string");
    } catch (e) {
      die(`AMEND is not JSON: ${(e as Error).message}`);
    }
    const gh = new GitHub({ repo: requireRepo() });
    const { FactoryStore } = await import("./lib/store.js");
    const { releaseReports } = await import("./commands/sandbox-reports.js");
    const n = await releaseReports(new FactoryStore(gh), keys);
    process.stdout.write(`${n} report(s) wait again: the amendment never reached a trial\n`);
    return 0;
  }
  die("usage: bsf sandbox start | check | trial | freeze | land | release");
}

async function modelsCommand(): Promise<number> {
  const cfg = await factoryConfig();
  const models = cfg.models ?? {};
  const roles = ["triage", "spec", "builder", "verifier", "hardener", "scorer"];
  const missing = roles.filter((r) => typeof models[r] !== "string" || models[r] === "");
  if (missing.length > 0) {
    process.stderr.write(`bsf: the factory's settings have no model for: ${missing.join(", ")}\n`);
    return 1;
  }
  for (const r of roles) setOutput(`model_${r}`, models[r] ?? "");
  // A role a later release added borrows its stand-in's model until factory.yaml names one.
  for (const r of Object.keys(STAND_INS)) setOutput(`model_${r}`, modelOrStandIn(cfg, r) ?? "");
  for (const r of roles) process.stdout.write(`${r}: ${models[r] ?? ""}\n`);
  return 0;
}

async function dashboardCommand(args: Args): Promise<number> {
  const dir =
    typeof args["dir"] === "string" ? args["dir"] : findDashboard(dirname(fileURLToPath(import.meta.url)));
  if (dir === null) {
    die(
      "the built dashboard was not found. In a checkout, run `npm -w @bsf/dashboard run build` first, " +
        "or pass --dir PATH to the directory holding its index.html.",
    );
  }

  const port = typeof args["port"] === "string" ? Number(args["port"]) : 7777;
  if (!Number.isInteger(port) || port < 0 || port > 65535) die(`${String(args["port"])} is not a port`);

  const server = await serveDashboard({ root: dir, port }).catch((err: unknown) => {
    // The common one by far, and the message node gives for it says nothing
    // about what to do.
    if (/EADDRINUSE/.test(String(err))) {
      die(`port ${port} is already in use; pass --port with another one`);
    }
    throw err;
  });

  process.stdout.write(`${server.url}\n`);
  process.stdout.write("Serving the dashboard on this machine only. Ctrl-C to stop.\n");

  // Held open until the process is stopped; there is nothing else to do.
  await new Promise<void>((resolve) => {
    const stop = () => {
      void server.close().then(() => resolve());
    };
    process.once("SIGINT", stop);
    process.once("SIGTERM", stop);
  });
  return 0;
}

async function dashboardLinkCommand(args: Args): Promise<number> {
  const repo = typeof args["repo"] === "string" ? args["repo"] : "";
  const result = dashboardLink(repo);
  if (!result.ok) {
    process.stderr.write(`bsf: ${result.reason ?? "no link"}\n`);
    return 1;
  }
  process.stdout.write(`${result.url}\n`);
  return 0;
}

async function settingsCommand(args: Args): Promise<number> {
  const root = typeof args["root"] === "string" ? args["root"] : process.cwd();
  const result = runSettings({ root, ...(typeof args["set"] === "string" ? { set: args["set"] } : {}) });
  process.stdout.write(`${result.lines.join("\n")}\n`);
  if (!result.ok) return 1;
  if (result.changed.length > 0) {
    process.stdout.write("Open it as a pull request with the factory:settings label so the factory's check can pass it.\n");
  }
  return 0;
}

async function doctorCommand(args: Args): Promise<number> {
  const root = typeof args["root"] === "string" ? args["root"] : process.cwd();
  const repo = typeof args["repo"] === "string" ? args["repo"] : undefined;

  const report = await runDoctor({
    root,
    fixModes: args["fix-modes"] === true,
    ...(repo === undefined ? {} : { gh: new GitHub({ repo }) }),
  });

  const broken = report.findings.filter((f) => f.severity === "broken").length;
  // `--quiet` is for a workflow that only wants the verdict: the exit code
  // gates whether a run worth minutes of agent time should start at all.
  if (args["quiet"] === true) {
    setOutput("broken", String(broken));
    setOutput("installed", String(report.installed));
    return broken > 0 ? 1 : 0;
  }

  if (args["json"] === true) {
    process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
  } else {
    process.stdout.write(`${formatReport(report)}\n`);
  }

  setOutput("broken", String(broken));
  setOutput("installed", String(report.installed));
  // A factory that is simply not installed is not a failure to report: the
  // skill calls this to find out which mode it is in.
  return broken > 0 ? 1 : 0;
}

async function localHookCommand(args: Args): Promise<number> {
  const lh = await import("./commands/local-hook.js");
  const repoPath = typeof args["repo-path"] === "string" ? args["repo-path"] : process.cwd();
  const repo = typeof args["repo"] === "string" ? args["repo"] : process.env["GITHUB_REPOSITORY"];

  const agents = await import("./commands/local-hook-agents.js");
  const named = args["agent"];
  if (named !== undefined && !agents.isHookAgent(named)) {
    die(`unknown agent ${String(named)}. One of: ${agents.HOOK_AGENTS.join(", ")}`);
  }

  // Which agents this computer has, for setup to name them in its question.
  if (args["detect"] === true) {
    const found = agents.detectAgents(agents.realEnv(), repoPath);
    for (const a of found) process.stdout.write(`${a}\t${agents.AGENT_LABEL[a]}\n`);
    return 0;
  }

  if (args["install"] === true || args["uninstall"] === true) {
    const env = agents.realEnv();
    if (args["uninstall"] === true) {
      const results = named === undefined ? agents.uninstallAll(env, repoPath) : [agents.uninstallAgent(named, { env, repoPath })];
      const changed = results.filter((r) => r.changed);
      if (changed.length === 0) {
        process.stdout.write("the correction hook is not installed here\n");
        return 0;
      }
      for (const r of changed) process.stdout.write(`${r.note}\n`);
      return 0;
    }
    if (repo === undefined || repo === "") die("usage: bsf local-hook --install --repo OWNER/NAME [--agent NAME]");
    const info = await new GitHub({ repo }).get<{ private?: boolean }>(`repos/${repo}`);
    if (info.private !== true && args["allow-public"] !== true) {
      die(
        `${repo} is public. What you correct an agent on would be written into work items and Actions runs anyone can read. ` +
          `Run again with --allow-public if that is fine, or use a private repo.`,
      );
    }
    const targets = named === undefined ? agents.detectAgents(env, repoPath) : [named];
    if (targets.length === 0) {
      process.stdout.write("no coding agent found on this computer, so there is nothing to install the hook into\n");
      return 0;
    }
    const at = nowIso();
    for (const t of targets) process.stdout.write(`${agents.installAgent(t, { env, repo, repoPath, at }).note}\n`);
    process.stdout.write(
      `From now on a message to ${targets.length === 1 ? "that agent" : "those agents"} that corrects it is recorded on ${repo}, ` +
        `redacted and cut short, for the next scheduled hardening review to read in batch with everything else said since the last one. ` +
        `Nothing starts a run by itself. Every message you send is also kept in a private file on this computer, which the factory reads when it looks for corrections. ` +
        `It is never sent anywhere. Delete it with: bsf local-hook --forget --repo ${repo}. See what was recorded with: bsf local-hook --sent. ` +
        `Remove the hook any time with: bsf local-hook --uninstall\n`,
    );
    return 0;
  }

  // What this machine has sent. The hook reads what someone types at an agent
  // and turns it into a work item in a repository, so this is how they answer
  // "what left my machine" without going and reading that repository.
  // Delete the private copy of what was typed, for one repository.
  if (args["forget"] === true) {
    if (repo === undefined || repo === "") die("usage: bsf local-hook --forget --repo OWNER/NAME");
    process.stdout.write(
      lh.forgetSaid(lh.saidPath(repo))
        ? `deleted what this computer saved of your messages for ${repo}\n`
        : `nothing was saved on this computer for ${repo}\n`,
    );
    return 0;
  }

  if (args["sent"] === true) {
    process.stdout.write(`${lh.renderSent(lh.readSent())}\n`);
    return 0;
  }

  const readStdin = async (): Promise<string> => {
    const chunks: Buffer[] = [];
    for await (const c of process.stdin) chunks.push(c as Buffer);
    return Buffer.concat(chunks).toString("utf8");
  };

  // The slow half, started by hook mode in a process the agent is not waiting
  // for: durably record what was said, then remember it so the same words are
  // not recorded twice. This never opens a run or a PR; the next scheduled
  // hardening review is what reads this, in batch, with everything else.
  if (args["deliver"] === true) {
    try {
      const d = JSON.parse(await readStdin()) as {
        repo?: string;
        key?: string;
        record?: { at?: string; by?: string; kind?: string; text?: string; url?: string };
        agent?: string;
        priorTurn?: string;
      };
      if (
        typeof d.repo !== "string" ||
        typeof d.key !== "string" ||
        typeof d.agent !== "string" ||
        d.record === undefined ||
        typeof d.record.at !== "string" ||
        typeof d.record.by !== "string" ||
        typeof d.record.text !== "string"
      ) {
        return 0;
      }
      if (lh.alreadySent(d.key)) return 0;
      const { FactoryStore, recordHookSaid } = await import("./lib/store.js");
      const { summaryLine } = await import("./commands/corrections.js");
      await recordHookSaid(new FactoryStore(new GitHub({ repo: d.repo })), {
        at: d.record.at,
        agent: d.agent,
        who: d.record.by,
        text: d.record.text,
        ...(d.priorTurn === undefined ? {} : { priorTurn: d.priorTurn }),
      });
      const title = summaryLine({ at: d.record.at, by: d.record.by, kind: "local_session", text: d.record.text });
      lh.markSent(d.key, undefined, { at: nowIso(), title, repo: d.repo });
    } catch {
      // Silent by design.
    }
    return 0;
  }

  // Hook mode. Nothing here may print or fail: the harness can feed a hook's
  // output to the agent, and a broken hook must never break a session. Cursor
  // alone needs a reply, and gets it first so nothing below can delay it.
  const agent = typeof named === "string" && agents.isHookAgent(named) ? named : "claude-code";
  if (agent === "cursor") process.stdout.write('{"continue":true}');
  // Gemini CLI reads a hook's stdout as JSON, so it gets an empty object.
  if (agent === "gemini-cli") process.stdout.write("{}");
  try {
    if (repo === undefined || repo === "") return 0;
    const run = agents.runHook({
      agent,
      stdin: await readStdin(),
      ...(typeof args["repo-path"] === "string" ? { repoPath: args["repo-path"] } : {}),
      consents: agents.readConsents(),
      who: process.env["USER"] ?? process.env["USERNAME"] ?? "local",
      now: nowIso(),
    });
    // Every message goes to a private file on this computer, which mining reads.
    // It is never sent anywhere. What follows records only a judged correction.
    if (run.said !== undefined) lh.recordSaid(lh.saidPath(repo), run.said);
    const c = run.capture;
    if (!c.send || c.key === undefined || c.record === undefined) return 0;
    if (lh.alreadySent(c.key)) return 0;
    agents.deliverInBackground(
      { node: process.execPath, script: process.argv[1] ?? "" },
      { repo, key: c.key, record: c.record, agent, ...(run.priorTurn === undefined ? {} : { priorTurn: run.priorTurn }) },
    );
  } catch {
    // Silent by design.
  }
  return 0;
}

async function contributeCorrectionsCommand(args: Args): Promise<number> {
  const file =
    typeof args["from"] === "string"
      ? args["from"]
      : typeof args["out"] === "string"
        ? args["out"]
        : "factory-contribution.json";

  if (args["submit"] === true) {
    if (!existsSync(file)) {
      die(`${file} does not exist. Run \`bsf contribute-corrections\` first, read it, then --submit.`);
    }
    const contribution = JSON.parse(readFileSync(file, "utf8")) as Contribution;
    if (contribution.schema !== "contribution/1") {
      die(`${file} is not a contribution file`);
    }
    if (contribution.proposals.length === 0) {
      process.stdout.write("that file has no ideas left in it; nothing submitted\n");
      return 0;
    }

    const repo = typeof args["repo"] === "string" ? args["repo"] : contribution.repo;
    const gh = new GitHub({ repo });
    const res = await submitContribution({
      gh,
      contribution,
      repoPath: typeof args["repo-path"] === "string" ? args["repo-path"] : process.cwd(),
    });
    if ("nothing" in res) {
      process.stdout.write(`${res.nothing}\n`);
      return 0;
    }
    process.stdout.write(
      `${res.merge.added.length} new, ${res.merge.folded.length} already proposed, ` +
        `${res.merge.skipped.length} already decided\n` +
        `PR #${res.pull}  ${res.url}\n`,
    );
    setOutput("pull", String(res.pull));
    return 0;
  }

  // Mining half: identical to what setup does, writing a file for the person
  // to read instead of the factory's guardrail list.
  const repoPath = typeof args["repo-path"] === "string" ? args["repo-path"] : process.cwd();
  const exclude =
    typeof args["exclude"] === "string"
      ? args["exclude"].split(",").map((x) => x.trim()).filter((x) => x !== "")
      : undefined;

  const report = await mineCorrections({
    repoPath,
    ...(typeof args["repo"] === "string" ? { repo: args["repo"] } : {}),
    ...(exclude === undefined ? {} : { excludeSessions: exclude }),
  });
  process.stdout.write(`${report.note}\n`);

  if (report.corrections.length === 0) {
    // Deliberately not mining the repository's own history here: setup
    // already did that, and it is the same for everyone. Only what is on this
    // machine is new.
    process.stdout.write("nothing found in the sessions on this machine\n");
    return 0;
  }

  const proposals = proposalsFrom(clusterCorrections(report.corrections));
  const doc: Contribution = {
    schema: "contribution/1",
    repo: typeof args["repo"] === "string" ? args["repo"] : repoPath,
    mined_at: nowIso(),
    proposals,
  };
  writeFileSync(file, `${JSON.stringify(doc, null, 2)}\n`);

  process.stdout.write(`\n${proposals.length} idea(s), written to ${file}:\n\n`);
  for (const g of proposals) {
    process.stdout.write(`  ${g.title.replace(/\s+/g, " ")}\n`);
  }
  process.stdout.write(
    `\nThat text is from your own sessions and would be visible to everyone with\n` +
      `access to the repo. Open ${file}, delete any idea you would rather not\n` +
      `share, then run:\n\n  bsf contribute-corrections --submit --from ${file}\n`,
  );
  setOutput("mined", String(proposals.length));
  return 0;
}

function schemaSurfaceCommand(args: Args): number {
  const frozenPath = join(SCHEMA_DIR, "SURFACE.json");
  const live = surfaceForDirectory(SCHEMA_DIR);

  if (args["freeze"] === true) {
    // Re-freezing is how a breaking change would get past CI, so it is refused
    // unless the schema's major was raised.
    // A new major release of the whole factory may start from a clean freeze:
    // `--new-major N` says so, and the earlier shape is no longer promised.
    const newMajor = typeof args["new-major"] === "string" ? Number(args["new-major"]) : null;
    if (newMajor !== null) {
      const was = existsSync(frozenPath) ? readFrozen(frozenPath).schema_major : 0;
      if (!Number.isInteger(newMajor) || newMajor <= was) {
        process.stderr.write(`--new-major must be a whole number above the frozen ${was}\n`);
        return 1;
      }
      const at = new Date().toISOString().slice(0, 10);
      writeFrozen(frozenPath, live, at, newMajor);
      process.stdout.write(`froze ${Object.keys(live).length} schema files at ${at} as major ${newMajor}\n`);
      return 0;
    }
    if (existsSync(frozenPath)) {
      const drift = compareSurface(readFrozen(frozenPath).surface, live);
      const uncovered = uncoveredBreaking(readFrozen(frozenPath).surface, live, drift);
      if (uncovered.length > 0) {
        process.stderr.write(freezeRefusal(uncovered));
        setOutput("breaking", String(uncovered.length));
        return 1;
      }
    }
    const at = new Date().toISOString().slice(0, 10);
    writeFrozen(frozenPath, live, at, existsSync(frozenPath) ? readFrozen(frozenPath).schema_major : 1);
    const files = Object.keys(live).length;
    process.stdout.write(`froze ${files} schema files at ${at}\n`);
    return 0;
  }

  if (!existsSync(frozenPath)) {
    die(`${frozenPath} does not exist; run bsf schema-surface --freeze once to record the frozen shape`);
  }
  const frozen = readFrozen(frozenPath).surface;
  const drift = compareSurface(frozen, live);
  const breaking = uncoveredBreaking(frozen, live, drift);
  const widening = drift.filter((d) => d.kind === "widening");
  const additive = drift.filter((d) => d.kind === "additive");

  for (const d of additive) process.stdout.write(`additive  ${d.file}${d.pointer} ${d.what}\n`);
  for (const d of widening) {
    process.stdout.write(`widening  ${d.file}${d.pointer} ${d.what} (a reader on the frozen major rejects it)\n`);
  }
  for (const d of breaking) process.stderr.write(`BREAKING  ${d.file}${d.pointer} ${d.what}\n`);

  if (breaking.length > 0) {
    process.stderr.write(
      `\n${breaking.length} breaking change(s). Either undo them, or make this a new major ` +
        `release of the factory (raise the schema's major), then re-freeze.\n`,
    );
    setOutput("breaking", String(breaking.length));
    return 1;
  }
  if (drift.length === 0) process.stdout.write("the schemas match the frozen shape exactly\n");
  return 0;
}

function stepReportCommand(args: Args): number {
  const role = args["role"];
  const out = args["out"];
  if (typeof role !== "string" || typeof out !== "string") {
    die("usage: bsf step-report --role R --out PATH [--usage PATH]");
  }
  const exit = typeof args["exit"] === "string" ? args["exit"] : "ok";
  const report = buildStepReport({
    harness: (typeof args["harness"] === "string" ? args["harness"] : "claude-code") as Harness,
    role,
    model: typeof args["model"] === "string" ? args["model"] : process.env["FACTORY_MODEL"] ?? "unknown",
    exit: exit as "ok" | "failed" | "timeout" | "cancelled",
    durationSec: typeof args["duration"] === "string" ? Number(args["duration"]) : 0,
    filesChanged: changedFilesFromGit(process.cwd()),
    transcript: typeof args["transcript"] === "string" ? args["transcript"] : "",
    ...(typeof args["usage"] === "string" ? { usagePath: args["usage"] } : {}),
    // gh-aw writes its session evidence under RUNNER_TEMP in the agent job.
    sessionDirs: sessionDirs(args),
  });
  writeStepReport(out, report);
  process.stdout.write(
    `${role}: ${report.exit}, ${report.tokens.in}+${report.tokens.out} tokens, ` +
      `$${report.cost_usd.toFixed(4)} (${report.cost_source})\n`,
  );
  return 0;
}

/** Where gh-aw's agent-session.jsonl and token-usage.jsonl may be. */
function sessionDirs(args: Args): readonly string[] {
  if (typeof args["session-dir"] === "string") return [args["session-dir"]];
  const temp = process.env["RUNNER_TEMP"];
  const dirs = ["/tmp/gh-aw"];
  if (temp !== undefined && temp !== "") dirs.unshift(`${temp}/gh-aw`, `${temp}/gh-aw/agent`);
  return dirs;
}

/* ----------------------------------------------------- role steps and gate 2 */

function requireOut(args: Args, usage: string): string {
  const out = args["out"];
  if (typeof out !== "string") die(usage);
  return out;
}

async function fetchWorkItemCommand(id: string | undefined, args: Args): Promise<number> {
  if (id === undefined) die("usage: bsf fetch-work-item ID --out PATH [--spec-only] [--with-triage]");
  const out = requireOut(args, "usage: bsf fetch-work-item ID --out PATH");
  const r = await fetchWorkItem({
    gh: new GitHub({ repo: requireRepo() }),
    id,
    out,
    ...(args["spec-only"] === true ? { specOnly: true } : {}),
    ...(args["with-triage"] === true ? { withTriage: true } : {}),
    ...(args["with-shortlist"] === true ? { withShortlist: true } : {}),
  });
  process.stdout.write(
    `${r.id} -> ${r.wrote}${r.specOnly ? " (spec only)" : ""}` +
      `${r.strippedBody && !r.specOnly ? "; the author is not trusted, so their text was withheld" : ""}` +
      `${r.includedTriage ? "; with triage's notes" : ""}\n`,
  );
  return 0;
}

/** What the spec gate checks against: the default branch's policy, and the checkout the spec was researched in. */
async function specGate(args: Args): Promise<Omit<SpecGateInput, "spec">> {
  const { specGateFor } = await import("./commands/spec-check.js");
  return specGateFor(typeof args["pipeline"] === "string" ? args["pipeline"] : undefined);
}

/** Whether this job's agent stopped on budget, in which case what it half wrote is not applied. */
async function stoppedOnBudget(role: string): Promise<boolean> {
  const { readBudgetStop, budgetReason } = await import("./lib/budget-stop.js");
  const stop = readBudgetStop();
  if (stop !== null) process.stdout.write(`${budgetReason(role, stop)}; its output is not applied\n`);
  return stop !== null;
}

async function writeSpecCommand(id: string | undefined, args: Args): Promise<number> {
  const from = args["from"];
  if (id === undefined || typeof from !== "string") die("usage: bsf write-spec ID --from PATH");
  if (await stoppedOnBudget("spec")) return 0;
  const r = await writeSpec(new GitHub({ repo: requireRepo() }), id, from, nowIso(), await specGate(args));
  process.stdout.write(
    r.held === true
      ? `${r.id} waits for the person: the plan raised conflicts with the repository's own rules, and they were asked about them\n`
      : `spec stored on ${r.id}\n`,
  );
  return 0;
}

/** The same gate write-spec applies, run on a draft so what fails can be fixed. */
async function specCheckCommand(args: Args): Promise<number> {
  const file = args["file"];
  if (typeof file !== "string") die("usage: bsf spec check --file PATH [--pipeline P]");
  let spec: SpecLike;
  try {
    spec = JSON.parse(readFileSync(file, "utf8")) as SpecLike;
  } catch (e) {
    process.stderr.write(`${file} is not JSON: ${(e as Error).message}\n`);
    return 1;
  }
  const { specCheckProblems } = await import("./commands/spec-check.js");
  const problems = await specCheckProblems(spec, typeof args["pipeline"] === "string" ? args["pipeline"] : undefined);
  if (problems.length === 0) {
    const raised = Array.isArray(spec.conflicts) ? spec.conflicts.length : 0;
    process.stdout.write(
      raised === 0
        ? "the spec passes the gate\n"
        : `the spec passes the gate. It raises ${raised} conflict(s), so the build will not start until the person who asked answers\n`,
    );
    return 0;
  }
  process.stderr.write(`the spec would be rejected:\n  - ${problems.join("\n  - ")}\n`);
  return 1;
}

async function writeTriageCommand(id: string | undefined, args: Args): Promise<number> {
  const from = args["from"];
  if (id === undefined || typeof from !== "string") die("usage: bsf write-triage WORK_ITEM --from PATH");
  if (await stoppedOnBudget("triage")) return 0;
  const { writeTriage, triageProblems, recordStepRejection } = await import("./commands/run-lifecycle.js");
  const gh = new GitHub({ repo: requireRepo() });
  let result: unknown;
  try {
    result = JSON.parse(readFileSync(from, "utf8"));
  } catch (e) {
    const msg = `invalid JSON in ${from}: ${(e as Error).message}`;
    await recordStepRejection(gh, process.env["GITHUB_RUN_ID"] ?? "", "triage", msg, nowIso()).catch(() => undefined);
    die(`${from}: ${(e as Error).message}`);
  }
  const problems = triageProblems(result);
  if (problems.length > 0) {
    await recordStepRejection(gh, process.env["GITHUB_RUN_ID"] ?? "", "triage", problems.join("; "), nowIso()).catch(
      () => undefined,
    );
    die(`the triage result was rejected:\n  - ${problems.join("\n  - ")}`);
  }
  const status = await writeTriage(gh, id, result as never, nowIso());
  process.stdout.write(`${id} is ${status}\n`);
  return 0;
}

/** The previous attempt's gate failures, which after-gates stored on the data ref. Writes nothing when there are none. */
async function fetchGateFailuresCommand(id: string | undefined, args: Args): Promise<number> {
  if (id === undefined) die("usage: bsf fetch-gate-failures WORK_ITEM --out PATH [--files-dir DIR]");
  const out = requireOut(args, "usage: bsf fetch-gate-failures WORK_ITEM --out PATH [--files-dir DIR]");
  const { FactoryStore } = await import("./lib/store.js");
  const { gateFailuresPath } = await import("./commands/run-lifecycle.js");
  const text = await new FactoryStore(new GitHub({ repo: requireRepo() })).data.read(gateFailuresPath(id));
  if (text === null) {
    process.stdout.write(`no gate failures recorded for ${id}\n`);
    return 0;
  }
  mkdirSync(dirname(out), { recursive: true });
  let record = text;
  // The captures the acceptance judge said no to, so the builder can look at them.
  if (typeof args["files-dir"] === "string" && args["files-dir"] !== "") {
    const { withCaptureFiles } = await import("./commands/acceptance.js");
    const { MEDIA_REF } = await import("./lib/dataref.js");
    const media = new FactoryStore(new GitHub({ repo: requireRepo() }), MEDIA_REF);
    const filesDir = args["files-dir"];
    const made = await withCaptureFiles(
      text,
      filesDir,
      async (commit, path) => {
        const b64 = await media.data.readBase64At(commit, path);
        return b64 === null ? null : Buffer.from(b64, "base64");
      },
      (path, bytes) => {
        mkdirSync(dirname(path), { recursive: true });
        writeFileSync(path, bytes);
      },
    );
    record = made.text;
    if (made.wrote.length > 0) process.stdout.write(`${made.wrote.length} capture file(s) -> ${filesDir}\n`);
    if (made.missed.length > 0) process.stdout.write(`could not fetch: ${made.missed.join(", ")}\n`);
  }
  writeFileSync(out, record);
  process.stdout.write(`${id}'s gate failures -> ${out}\n`);
  return 0;
}

/** `bsf acceptance`: the judge for a work item's commit, with the factory's key and the acceptance model. */
async function acceptanceCliCommand(args: Args): Promise<number> {
  const { acceptanceCommand } = await import("./commands/acceptance.js");
  const { anthropicComplete } = await import("./commands/chief-of-staff.js");
  const cfg = await factoryConfig();
  const model = modelFor(cfg, "acceptance");
  const key = process.env["ANTHROPIC_API_KEY"] ?? "";
  return acceptanceCommand(args, {
    gh: new GitHub({ repo: requireRepo() }),
    root: process.cwd(),
    now: nowIso(),
    model,
    complete: key === "" ? null : anthropicComplete(key, model),
  });
}

async function fetchArtifactCommand(name: string | undefined, args: Args): Promise<number> {
  if (name === undefined) die("usage: bsf fetch-artifact NAME --out PATH [--run-id N]");
  const out = requireOut(args, "usage: bsf fetch-artifact NAME --out PATH");
  const runId = typeof args["run-id"] === "string" ? args["run-id"] : process.env["GITHUB_RUN_ID"];
  const r = await fetchArtifact(new GitHub({ repo: requireRepo() }), name, out, runId);
  process.stdout.write(r.found ? `${r.name} -> ${r.wrote}\n` : `${r.name} is not in this run; wrote an empty result\n`);
  return 0;
}

async function reportCommand(second: string | undefined, args: Args): Promise<number> {
  const gh = new GitHub({ repo: requireRepo() });
  const workItem = typeof args["work-item"] === "string" ? args["work-item"] : "";
  if (second === "store") {
    // `bsf report store --role R --dir DIR --work-item WI [--attempt N]`
    const role = typeof args["role"] === "string" ? args["role"] : "";
    const dir = typeof args["dir"] === "string" ? args["dir"] : "";
    if (role === "" || dir === "" || workItem === "") die("usage: bsf report store --role R --dir DIR --work-item WI [--attempt N]");
    const attempt = Number(args["attempt"] ?? 1);
    const { storeReport } = await import("./commands/pr-report.js");
    // A briefing is stored even when it is thin, and what it lacks goes on the PR.
    let notes: string[] = [];
    if (role === "briefer" && typeof args["context"] === "string" && args["context"] !== "") {
      const { checkBriefDir } = await import("./commands/brief.js");
      notes = checkBriefDir(dir, args["context"]).map((p) => `the briefing is incomplete: ${p}`);
    } else if (role !== "verifier") {
      // Every role's breakdowns are held to the briefer's standard: a PR
      // without a briefing shows these, so they are what a person reads.
      const { checkBreakdownDir } = await import("./commands/breakdown.js");
      notes = checkBreakdownDir(dir, null).map((p) => `the breakdowns fall short: ${p}`);
    }
    const { readBudgetStop, budgetReason, withdrawPass, BUDGET_REMEDY } = await import("./lib/budget-stop.js");
    const stop = readBudgetStop();
    if (stop !== null) {
      if (role === "verifier" && withdrawPass(dir)) process.stdout.write("the verifier stopped on budget, so its pass is withdrawn\n");
      notes = [`${budgetReason(role, stop)}. This report is unfinished. ${BUDGET_REMEDY}.`, ...notes];
    }
    const r = await storeReport({
      gh, dir, role, workItem, attempt: Number.isInteger(attempt) && attempt > 0 ? attempt : 1, now: nowIso(),
      ...(typeof args["commit"] === "string" && args["commit"] !== "" ? { commit: args["commit"] } : {}),
      ...(notes.length === 0 ? {} : { notes }),
    });
    if (r === null) {
      // Not a silent skip: nothing is stored, so the PR will show nothing from this step, and the log says so.
      factoryBroke(`the ${role} wrote no report in ${dir}, so the PR has nothing from it. Its instructions ask for a report every time it works; if it stopped on purpose (nothing to change, or its budget ran out) its own stop line says so.`);
      process.stdout.write(`the ${role} wrote no report\n`);
      return 0;
    }
    process.stdout.write(`stored the ${role}'s report: ${r.report.blocks.length} block(s)\n`);
    for (const p of r.problems) process.stdout.write(`  problem: ${p}\n`);
    return 0;
  }
  if (second === "brief-context") {
    // `bsf report brief-context --work-item WI --pr N --out DIR`: everything the briefer reads.
    const pr = Number(args["pr"]);
    const out = typeof args["out"] === "string" ? args["out"] : "";
    if (workItem === "" || !Number.isInteger(pr) || pr <= 0 || out === "") die("usage: bsf report brief-context --work-item WI --pr N --out DIR");
    const { writeBriefContext } = await import("./commands/brief.js");
    const r = await writeBriefContext({ gh, workItem, pr, out });
    process.stdout.write(`laid out ${r.files} changed file(s) and ${r.evidence} piece(s) of evidence in ${out}\n`);
    return 0;
  }
  if (second === "shortfall") {
    // `bsf report shortfall --work-item WI --attempt N`: whether the briefing just stored should be
    // written again, and the check's list to give the next attempt. Sets the outputs short and feedback.
    const attempt = Number(args["attempt"]);
    if (workItem === "" || !Number.isInteger(attempt) || attempt < 1) die("usage: bsf report shortfall --work-item WI --attempt N");
    const { briefShortfall } = await import("./commands/breakdown.js");
    const { reportPath } = await import("./commands/pr-report.js");
    const { FactoryStore } = await import("./lib/store.js");
    const stored = await new FactoryStore(gh).data.readJson<{ attempt: number; degraded?: string[] }>(reportPath(workItem, "briefer"));
    const { budgetStopOf } = await import("./commands/run-lifecycle.js");
    // A briefer stopped at its cap is not asked again: the next try has the same one.
    const capped = await budgetStopOf(new FactoryStore(gh), process.env["GITHUB_RUN_ID"] ?? "", ["briefer"]);
    const r = capped === null ? briefShortfall(stored, attempt) : { short: false, feedback: "", why: "the briefer stopped on budget, so it is not asked again" };
    process.stdout.write(`${r.why}\n`);
    setOutput("short", String(r.short));
    setOutput("feedback", r.feedback);
    return 0;
  }
  if (second === "guide") {
    // `bsf report guide`: how to write technical.md and conceptual.md, for whichever role writes them.
    const { BREAKDOWN_GUIDE } = await import("./commands/breakdown.js");
    process.stdout.write(BREAKDOWN_GUIDE);
    return 0;
  }
  if (second === "breakdown-check") {
    // `bsf report breakdown-check --dir DIR [--base REF]`: the breakdowns against the standard.
    const dir = typeof args["dir"] === "string" ? args["dir"] : "";
    if (dir === "") die("usage: bsf report breakdown-check --dir DIR [--base REF]");
    const { changedSince, checkBreakdownDir } = await import("./commands/breakdown.js");
    const changed = changedSince(typeof args["base"] === "string" ? args["base"] : null);
    if (changed === null) process.stdout.write("could not list the changed files from git, so file coverage is not checked\n");
    const problems = checkBreakdownDir(dir, changed);
    if (problems.length === 0) {
      process.stdout.write("the breakdowns meet the standard\n");
      return 0;
    }
    process.stdout.write(`the breakdowns are not done yet:\n${problems.map((p) => `  - ${p}`).join("\n")}\n`);
    return 1;
  }
  if (second === "brief-check") {
    // `bsf report brief-check --dir DIR --context DIR`: the checks, for the briefer to run before it finishes.
    const dir = typeof args["dir"] === "string" ? args["dir"] : "";
    const context = typeof args["context"] === "string" ? args["context"] : "";
    if (dir === "" || context === "") die("usage: bsf report brief-check --dir DIR --context DIR");
    const { checkBriefDir } = await import("./commands/brief.js");
    const problems = checkBriefDir(dir, context);
    if (problems.length === 0) {
      process.stdout.write("the briefing is complete\n");
      return 0;
    }
    process.stdout.write(`the briefing is not complete yet:\n${problems.map((p) => `  - ${p}`).join("\n")}\n`);
    return 1;
  }
  if (second === "publish") {
    // `bsf report publish --work-item WI --pr N`
    const pr = Number(args["pr"]);
    if (workItem === "" || !Number.isInteger(pr) || pr <= 0) die("usage: bsf report publish --work-item WI --pr N");
    const { publishReport } = await import("./commands/pr-report.js");
    const r = await publishReport({ gh, workItem, pr, now: nowIso() });
    process.stdout.write(r.problems.length === 0 ? `PR #${pr} shows its proof\n` : `PR #${pr} is missing: ${r.problems.join("; ")}\n`);
    for (const d of r.degraded) process.stdout.write(`  note: ${d}\n`);
    return 0;
  }
  if (second === "setup") {
    // `bsf report setup --dir D --trial-dir T --tier X --out BODY [--extra FILE]`, where FILE is
    // { "focus": [{ "title", "detail" }], "links": [{ "label", "url" }] } from the workflow.
    const dir = typeof args["dir"] === "string" ? args["dir"] : "";
    const trialDir = typeof args["trial-dir"] === "string" ? args["trial-dir"] : "";
    const out = typeof args["out"] === "string" ? args["out"] : "";
    if (dir === "" || out === "") die("usage: bsf report setup --dir D --trial-dir T --tier X --out BODY [--extra FILE]");
    const extra = (typeof args["extra"] === "string" && existsSync(args["extra"])
      ? JSON.parse(readFileSync(args["extra"], "utf8"))
      : {}) as { focus?: { title: string; detail: string }[]; links?: { label: string; url: string }[] };
    const { renderSetupReport } = await import("./commands/pr-report.js");
    const r = await renderSetupReport({
      gh, dir, trialDir, runId: process.env["GITHUB_RUN_ID"] ?? "local",
      tier: typeof args["tier"] === "string" ? args["tier"] : "unknown",
      extraFocus: (extra.focus ?? []).filter((f) => f.title !== "" && f.detail !== ""),
      links: extra.links ?? [],
      now: nowIso(),
      complete: await cheapComplete(),
    });
    writeFileSync(out, r.body);
    writeFileSync(`${out}.problems.json`, JSON.stringify(r.problems));
    writeFileSync(`${out}.degraded.json`, JSON.stringify(r.degraded));
    if (r.continued !== null) writeFileSync(`${out}.continued.md`, r.continued);
    process.stdout.write(r.problems.length === 0 ? "rendered the setup PR\n" : `rendered the setup PR; missing: ${r.problems.join("; ")}\n`);
    return 0;
  }
  if (second === "check") {
    // `bsf report check --pr N --problems FILE [--degraded FILE]`
    const pr = Number(args["pr"]);
    const file = typeof args["problems"] === "string" ? args["problems"] : "";
    if (!Number.isInteger(pr) || pr <= 0 || file === "") die("usage: bsf report check --pr N --problems FILE [--degraded FILE]");
    const notesFile = typeof args["degraded"] === "string" ? args["degraded"] : "";
    const notes = notesFile !== "" && existsSync(notesFile) ? (JSON.parse(readFileSync(notesFile, "utf8")) as string[]) : [];
    const { reportCheck } = await import("./commands/pr-report.js");
    await reportCheck(gh, pr, JSON.parse(readFileSync(file, "utf8")) as string[], notes);
    return 0;
  }
  die("usage: bsf report store ... | publish ... | setup ... | check ... | brief-context ... | brief-check ...");
}

async function storeMediaCommand(args: Args): Promise<number> {
  const dir = args["run-dir"];
  if (typeof dir !== "string") die("usage: bsf store-media --run-dir DIR [--run-id ID]");
  const runId =
    typeof args["run-id"] === "string" ? args["run-id"] : process.env["GITHUB_RUN_ID"] ?? "unknown";
  const r = await storeMedia(new GitHub({ repo: requireRepo() }), dir, runId, nowIso());
  process.stdout.write(
    r.files.length === 0
      ? "no media to store\n"
      : `stored ${r.files.length} file(s), ${Math.round(r.bytes / 1024)} KB\n`,
  );
  for (const s of r.skipped) process.stdout.write(`  skipped ${s.file}: ${s.why}\n`);
  return 0;
}

/** Put the standing goals for a lane into a role's input file, so the role weighs them without another command. */
async function addStandingGoals(path: string, lane: "gardening" | "hardening"): Promise<void> {
  try {
    const { FactoryStore } = await import("./lib/store.js");
    const { activeGoals, goalLines, readGoals } = await import("./commands/standing-goals.js");
    const lines = goalLines(activeGoals(await readGoals(new FactoryStore(new GitHub({ repo: requireRepo() }))), nowIso(), lane));
    if (lines.length === 0) return;
    const doc = JSON.parse(readFileSync(path, "utf8")) as Record<string, unknown>;
    writeFileSync(path, `${JSON.stringify({ ...doc, standing_goals: lines }, null, 2)}\n`);
  } catch {
    // Goals steer attention; a role runs fine without them.
  }
}

async function hardenContextCommand(id: string | undefined, args: Args): Promise<number> {
  if (id === undefined) die("usage: bsf harden-context ID --out PATH");
  const out = requireOut(args, "usage: bsf harden-context ID --out PATH");
  const r = await hardenContext({
    gh: new GitHub({ repo: requireRepo() }),
    now: nowIso(),
    id,
    out,
    root: process.cwd(),
  });
  await addStandingGoals(r.wrote, "hardening");
  process.stdout.write(`${r.active} active guardrail(s), ${r.proposed} proposed -> ${r.wrote}\n`);
  return 0;
}

async function reviewCollectCommand(args: Args): Promise<number> {
  const out = requireOut(args, "usage: bsf review-collect --out PATH");
  const root = trustedRoot() ?? process.cwd();
  const r = await reviewCollect({ gh: new GitHub({ repo: requireRepo() }), now: nowIso(), out, rubricsDir: join(root, ".factory/definition/rubrics") });
  process.stdout.write(`${r.runs} run(s) to grade${r.since === null ? "" : ` since ${r.since}`} -> ${r.wrote}\n`);
  return 0;
}

async function reviewWriteCommand(args: Args): Promise<number> {
  const scores = args["scores"];
  if (typeof scores !== "string") die("usage: bsf review-write --scores PATH [--plan]");
  const r = await reviewWrite({
    gh: new GitHub({ repo: requireRepo() }),
    now: nowIso(),
    scores,
    ...(args["plan"] === true ? { plan: true } : {}),
  });
  process.stdout.write(
    `${r.scored} scored, ${r.problems} problem(s), filed ${r.filed.length}, dispatched ${r.dispatched.length}\n`,
  );
  return 0;
}

async function gatesTests(args: Args): Promise<number> {
  const cfg = await factoryConfig();
  const gh = new GitHub({ repo: requireRepo() });
  const existingCheck = cfg.existing_ci?.test_check ?? null;

  // The default branch's command grades the pull request. A pull request that
  // changes how tests run is judged both ways: this old way first, then its
  // own new way (below). With no usable old way (a repair exists for that),
  // the new way is all there is, and that is recorded in the summary.
  const checkout = process.cwd();
  const waysIn = (root: string) => ({
    test: sandboxCommand("test", root),
    cmds: { test: sandboxCommandText("test", root), build: sandboxCommandText("build", root), coverage: sandboxCommandText("coverage", root) },
  });
  const oldWay = waysIn(judgeRoot());
  const newWay = judgeRoot() === checkout ? oldWay : waysIn(checkout);
  const { onlyNewWay, alsoNewWay } = pickWays(
    { usable: oldWay.test.kind === "command" || oldWay.test.kind === "none", cmds: oldWay.cmds },
    { runs: newWay.test.kind === "command", cmds: newWay.cmds },
    judgeRoot() !== checkout,
  );
  const way = onlyNewWay ? newWay : oldWay;
  const test = way.test;

  // Not knowing how to test a repo is not the same as the repo having no
  // tests. Reported neutral, it read as "nothing to run" on a repo with a
  // perfectly good `npm test`, and the aggregate gate would have passed a
  // change no test had seen.
  if (test.kind === "invalid") {
    const summary = `The sandbox manifest in this checkout is invalid, so the tests cannot be run:\n${test.errors.join("\n")}`;
    process.stdout.write(`${summary}\n`);
    await maybeReportCheck(args, "failure", "Sandbox manifest invalid", summary, "factory/gate-tests");
    setOutput("tests_source", "invalid_manifest");
    return 1;
  }
  if (test.kind === "no_manifest" && existingCheck === null) {
    // Before the manifest is on the default branch, failing here blocks the
    // pull request that lets setup write the manifest. After that, a missing
    // manifest is a real failure: a change would merge with no tests run.
    const { missingManifestTests } = await import("./commands/tests-gate.js");
    // Unknown counts as finished: a gate that cannot tell does not pass for want of a sandbox.
    const setupDone = await readOrSay("whether setup has finished", () => gh.setupFinished(), true, "It is taken as finished, so a missing sandbox fails this gate.");
    const verdict = missingManifestTests(setupDone);
    process.stdout.write(`${verdict.summary}\n`);
    await maybeReportCheck(args, verdict.conclusion, verdict.title, verdict.summary, "factory/gate-tests");
    setOutput("tests_source", verdict.source);
    return verdict.exitCode;
  }

  let env: Record<string, string> | undefined;
  if (test.kind === "command") {
    const { closedEnv } = await import("./commands/sandbox.js");
    const closed = closedEnv(process.env["GITHUB_WORKSPACE"] ?? process.cwd());
    if (closed === null && existingCheck === null) {
      const summary =
        "The sandbox was not started before the tests gate, so the tests would run without their dependencies " +
        "or their environment. The gate workflow runs `bsf sandbox start` first; a workflow that does not was edited.";
      process.stdout.write(`${summary}\n`);
      await maybeReportCheck(args, "failure", "Sandbox not started", summary, "factory/gate-tests");
      setOutput("tests_source", "no_sandbox");
      return 1;
    }
    if (closed !== null) env = closed;
  }
  // The sandbox was left down because the repo's own check judges this
  // commit. If that check never reports, the gate runs the tests itself,
  // and only then is the sandbox worth starting.
  const prepare =
    env === undefined && test.kind === "command" && existingCheck !== null
      ? {
          prepare: async () => {
            const { startSandbox, closedEnv } = await import("./commands/sandbox.js");
            const workspace = process.env["GITHUB_WORKSPACE"] ?? process.cwd();
            await startSandbox({
              root: process.cwd(),
              workspace,
              ...(process.env["FACTORY_SANDBOX_ENV"] === undefined ? {} : { secretBlob: process.env["FACTORY_SANDBOX_ENV"] }),
            });
            return closedEnv(workspace) ?? undefined;
          },
        }
      : {};
  // The build first, where the manifest has one: a test command is written to
  // follow it (dotnet test --no-build, a compiled test binary), and the sandbox
  // start runs only the install. The coverage command is the tests run so they
  // also write the report the coverage gate reads: one run, not two.
  const oldResult = await runTestsGate({
    gh,
    commit: headSha(),
    existingCheck,
    command: test.kind === "command" ? testChain(way.cmds) : null,
    root: process.cwd(),
    ...(env === undefined ? {} : { env }),
    ...prepare,
  });
  let result: TestsGateResult = oldResult;
  if (onlyNewWay) {
    result = {
      ...oldResult,
      summary: `The default branch has no usable way to run the tests, so this pull request's own way was used. That is recorded, not failed. ${oldResult.summary}`,
    };
  } else if (alsoNewWay) {
    // Judged both ways: the default branch's command above, this pull
    // request's own command now, so what the change does to the run shows.
    const newResult = await runTestsGate({
      gh,
      commit: headSha(),
      existingCheck: null,
      command: testChain(newWay.cmds),
      root: process.cwd(),
      ...(env === undefined ? {} : { env }),
      ...prepare,
    });
    result = bothWays(oldResult, newResult);
  }
  process.stdout.write(`${result.summary}\n`);
  await maybeReportCheck(
    args,
    result.conclusion,
    result.flaky === true ? "Passed on the second run" : result.conclusion === "success" ? "Tests passed" : result.conclusion === "neutral" ? "No tests" : "Tests failed",
    `${result.summary}\n\n${result.detail ?? ""}`,
    "factory/gate-tests",
  );
  setOutput("tests_source", result.source);
  return result.conclusion === "failure" ? 1 : 0;
}

async function mineCommand(args: Args): Promise<number> {
  const repoPath = typeof args["repo-path"] === "string" ? args["repo-path"] : process.cwd();
  const sources =
    typeof args["source"] === "string" ? args["source"].split(",").map((s) => s.trim()) : undefined;

  if (args["list"] === true) {
    const listing = await listSessions({ repoPath, ...(sources === undefined ? {} : { sources }) });
    process.stdout.write(`${listing.note}\n`);
    for (const s of listing.sessions) {
      process.stdout.write(
        `  ${(s.at ?? "unknown date").slice(0, 10)}  ${s.source.padEnd(10)} ${s.session}\n` +
          `${s.opening === "" ? "" : `      ${s.opening}\n`}`,
      );
    }
    // An empty result said nothing at all, which reads as a command that
    // failed rather than a repo with no past agent sessions to read.
    if (listing.sessions.length === 0) {
      process.stdout.write("No past agent sessions found for this repository, so there is nothing to mine.\n");
    }
    setOutput("sessions", String(listing.sessions.length));
    return 0;
  }

  const exclude =
    typeof args["exclude"] === "string"
      ? args["exclude"].split(",").map((s) => s.trim()).filter((s) => s !== "")
      : undefined;

  const remote = await gitRemote(repoPath);
  const slug = process.env["GITHUB_REPOSITORY"] ?? (remote === "" ? null : repoSlug(remote));

  const report = await mineCorrections({
    repoPath,
    ...(typeof args["repo"] === "string" ? { repo: args["repo"] } : slug === null ? {} : { repo: slug }),
    ...(sources === undefined ? {} : { sources }),
    ...(exclude === undefined ? {} : { excludeSessions: exclude }),
  });

  process.stdout.write(`${report.note}\n`);

  // The repository's own history needs no consent and no memex, so it is
  // mined either way — and on a repo no agent has touched, it is the only
  // mining that finds anything.
  const fromRepo = await mineRepo(repoPath);
  process.stdout.write(
    `the repository itself: ${fromRepo.reverts.length} revert(s), ${fromRepo.fixes.length} quick fix(es), ` +
      `${fromRepo.prose.length} written rule(s)\n`,
  );

  const fromGithubReal = await mineGithub({
    repo: slug,
    gh: ghAt(repoPath),
    filesInCommit: (sha) => filesInCommit(repoPath, sha),
  });
  process.stdout.write(`${fromGithubReal.note}\n`);

  const split = splitFindings({ session: report.corrections, repo: fromRepo, github: fromGithubReal });
  // Re-mining only adds to the list, so nothing already in it is lost.
  const out = typeof args["out"] === "string" ? args["out"] : GUARDRAILS_PATH;
  process.stdout.write(`${await visibilityNote(slug)}\n`);
  const classes = typeof args["classes"] === "string" ? args["classes"] : undefined;
  const done = await assembleMine({
    session: report,
    clear: split.clear,
    pending: split.pending,
    counts: {
      session_searches: report.searched,
      reverts: fromRepo.reverts.length,
      fixes: fromRepo.fixes.length,
      reviews: fromGithubReal.reviews === null ? null : fromGithubReal.reviews.length,
      bugs: fromGithubReal.bugs === null ? null : fromGithubReal.bugs.length,
      prose: fromRepo.prose.length,
    },
    notes: [report.note, fromGithubReal.note],
    ...(classes === undefined ? {} : { classesPath: classes }),
    out,
    reportPath: join(repoPath, ".factory/guardrails/mining-report.json"),
    root: repoPath,
    now: nowIso(),
  });
  for (const line of done.lines) process.stdout.write(`${line}\n`);
  // The plain-words copy follows the list, so a check of the two never disagrees.
  if (out === GUARDRAILS_PATH) {
    const { writeGuardrailsWithCopy, loadGuardrails } = await import("./lib/guardrails.js");
    writeGuardrailsWithCopy(repoPath, loadGuardrails(repoPath));
  }
  setOutput("mined", done.code === 0 ? "done" : "pending");
  return done.code;
}

/**
 * A plain line on who can read what mining writes. The repo only ever gets
 * the rule and where it came from, never what a person typed, so this is true
 * for a public repo and a private one. It says which one this is.
 */
async function visibilityNote(slug: string | null): Promise<string> {
  const never = "What you typed to your own agents stays on this computer. The repo only gets the rule and where it came from.";
  if (slug === null) return `Could not tell whether this repository is public. ${never}`;
  try {
    const info = await new GitHub({ repo: slug }).get<{ private?: boolean }>(`repos/${slug}`);
    return info.private === true ? `This repository is private. ${never}` : `This repository is public, so anyone can read what mining writes into it. ${never} Nothing quoted is stored.`;
  } catch {
    return `Could not tell whether this repository is public. ${never}`;
  }
}

async function gitRemote(root: string): Promise<string> {
  try {
    const { execFile } = await import("node:child_process");
    const { promisify } = await import("node:util");
    const { stdout } = await promisify(execFile)("git", ["remote", "get-url", "origin"], { cwd: root });
    return String(stdout).trim();
  } catch {
    return "";
  }
}

/**
 * Run the survey check or only the fundamentals copy check.
 *
 * args: CLI flags. `--root` is the checkout.
 * fundamentalsOnly: true for `bsf assess fundamentals`.
 * Returns 0 when nothing is wrong, 1 when the survey or the copy check failed.
 */
/**
 * Turn an accepted survey JSON file into `assessment.md`.
 *
 * args: `--from` is the JSON the writer produced. `--root` is the checkout
 * the markdown is written into (and where the mining report is read).
 * Returns 0 when the file was written, 1 when the JSON did not match the
 * survey's shape, 2 when the command line is wrong.
 */
function assessWriteCommand(args: Args): number {
  const from = args["from"];
  if (typeof from !== "string" || from === "") die("usage: bsf assess write --from FILE [--root DIR]");
  const root = typeof args["root"] === "string" ? args["root"] : process.cwd();
  const result = writeSurvey(from, root);
  for (const line of result.lines) process.stdout.write(`${line}\n`);
  return result.code;
}

function assessCommand(args: Args, fundamentalsOnly: boolean): number {
  const root = typeof args["root"] === "string" ? args["root"] : process.cwd();
  const problems = assessCheck(root, fundamentalsOnly);
  if (problems.length === 0) {
    process.stdout.write(fundamentalsOnly ? "fundamentals.md does not copy the house docs\n" : "the survey is complete\n");
    return 0;
  }
  for (const p of problems) process.stderr.write(`${p}\n`);
  return 1;
}


async function scoreCommand(args: Args): Promise<number> {
  const runsPath = args["runs"];
  const out = args["out"];
  if (typeof runsPath !== "string" || typeof out !== "string") {
    die("usage: bsf score --runs PATH --out PATH [--repeat N]");
  }
  const runs = JSON.parse(readFileSync(runsPath, "utf8")) as Parameters<typeof runScorers>[0]["runs"];
  const rubrics = loadRubrics(".factory/definition/rubrics");
  if (rubrics.length === 0) die("the factory has no rubrics installed");

  const grader = process.env["FACTORY_GRADER_PROVIDER"] ?? `anthropic:messages:${modelFor(await factoryConfig(), "scorer")}`;
  const repeat = typeof args["repeat"] === "string" ? Number(args["repeat"]) : 2;
  const report = await runScorers({
    rubrics,
    runs,
    graderProvider: grader,
    workDir: ".factory/work/scorers",
    repeat: Number.isInteger(repeat) && repeat > 0 ? repeat : 2,
  });

  for (const e of report.errors) process.stderr.write(`grading error: ${e}\n`);
  for (const u of report.unreliable) {
    process.stdout.write(`  not routed, the repeats disagreed: ${u}\n`);
  }
  mkdirSync(dirname(out), { recursive: true });
  writeFileSync(out, `${JSON.stringify({ failures: report.failures }, null, 2)}\n`);
  process.stdout.write(
    `${report.rows.length} grade(s), ${report.failures.length} failure(s) -> ${out}\n`,
  );
  return 0;
}

main(process.argv.slice(2))
  .then(async (code) => {
    // An agent that runs a bsf command is told, after it, where it stands against its limit.
    if (!process.argv.includes("--version")) {
      const { limitsFooter } = await import("./lib/agent-limits.js");
      const line = limitsFooter(process.argv[1]);
      if (line !== null) process.stderr.write(`${line}\n`);
    }
    process.exit(code);
  })
  .catch((err: unknown) => {
    process.stderr.write(`bsf: ${(err as Error).message ?? String(err)}\n`);
    process.exit(2);
  });
