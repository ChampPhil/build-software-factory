import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { GitHub } from "../lib/github.js";
import { applyUpgrade, closeUpgradePr, installedVersion, mergeDefinitionInto, openOrUpdateUpgradePr, planUpgrade, settingsSection, UPGRADE_BRANCH, UPGRADE_TITLE } from "./upgrade.js";

/**
 * `bsf upgrade plan | apply | pr` — see upgrade.ts for what each does.
 *
 *   bsf upgrade plan                                  is a newer release out? Sets the step's outputs.
 *   bsf upgrade apply --release DIR --sha COMMIT --body-file FILE  write the release's files into this checkout; the pull request's text names the commit.
 *   bsf upgrade pr --body-file FILE                   open or update the pull request and ask for auto-merge.
 *   bsf upgrade pr --close                            close the pull request when nothing is left to upgrade.
 *   bsf upgrade merge --assets DIR                    move this checkout's settings to a release's defaults (the setup skill calls it).
 */

type Args = Readonly<Record<string, string | boolean>>;

function output(name: string, value: string): void {
  const file = process.env["GITHUB_OUTPUT"];
  if (file === undefined) {
    process.stderr.write(`${name}=${value}\n`);
    return;
  }
  appendFileSync(file, `${name}=${value.replace(/[\r\n]/g, " ")}\n`);
}

const say = (text: string): void => {
  process.stdout.write(`${text}\n`);
};

function usage(): number {
  process.stderr.write(
    "usage: bsf upgrade plan\n" +
      "       bsf upgrade apply --release DIR --sha COMMIT --body-file FILE [--dry-run]\n" +
      "       bsf upgrade pr --body-file FILE | --close\n" +
      "       bsf upgrade merge --assets DIR [--dry-run]\n",
  );
  return 2;
}

export async function upgradeCommand(second: string | undefined, args: Args, env: NodeJS.ProcessEnv = process.env): Promise<number> {
  const root = typeof args["root"] === "string" ? resolve(args["root"]) : resolve(env["GITHUB_WORKSPACE"] ?? process.cwd());
  const repo = env["GITHUB_REPOSITORY"] ?? "";
  if (second === "plan") {
    if (repo === "") {
      process.stderr.write("bsf upgrade plan needs GITHUB_REPOSITORY, the repository this factory is installed in.\n");
      return 2;
    }
    const plan = await planUpgrade({ root, gh: new GitHub({ repo }) });
    say(plan.say);
    output("newer", plan.state === "newer" ? "true" : "false");
    output("tag", plan.tag ?? "");
    output("sha", plan.sha ?? "");
    output("source", plan.repo ?? "");
    output("installed", plan.installed ?? "");
    output("open_pull", plan.openPull === null ? "" : String(plan.openPull));
    // A pull request open for a release that is no longer ahead is stale.
    output("stale_pull", plan.openPull !== null && plan.state !== "newer" && plan.state !== "no-release" && plan.state !== "no-source" && plan.state !== "major" ? "true" : "false");
    return 0;
  }
  if (second === "apply") {
    const release = args["release"];
    const bodyFile = args["body-file"];
    const sha = args["sha"];
    if (typeof release !== "string" || typeof bodyFile !== "string" || typeof sha !== "string") return usage();
    const result = applyUpgrade({ root, release: resolve(release), sha, dryRun: args["dry-run"] === true });
    say(result.say);
    if (result.status === "refused") return 1;
    if (result.status === "nothing") {
      output("changed", "false");
      return 0;
    }
    for (const p of result.written) say(`  wrote ${p}`);
    for (const p of result.removed) say(`  removed ${p}`);
    output("changed", result.written.length + result.removed.length > 0 ? "true" : "false");
    output("version", result.to ?? "");
    output("workflows_changed", String(result.workflows.changed.length + result.workflows.added.length + result.workflows.removed.length));
    mkdirSync(dirname(resolve(bodyFile)), { recursive: true });
    writeFileSync(resolve(bodyFile), result.body);
    return 0;
  }
  if (second === "merge") {
    // The setup skill's installer calls this on an update: settings follow the new defaults, the owner's choices stay.
    const assets = args["assets"];
    if (typeof assets !== "string") return usage();
    const merged = mergeDefinitionInto(root, resolve(assets), args["dry-run"] === true);
    for (const line of settingsSection(merged)) say(line);
    for (const p of merged.policyAdded) {
      if (p.list === "pipelines.gardening.may_change") say("- Gardening can now add or tighten guardrails. The usual checks still apply.");
      else say(`- Added a protection to the policy: ${p.path} (${p.list}).`);
    }
    return 0;
  }
  if (second === "pr") {
    if (repo === "") {
      process.stderr.write("bsf upgrade pr needs GITHUB_REPOSITORY, the repository this factory is installed in.\n");
      return 2;
    }
    const gh = new GitHub({ repo });
    if (args["close"] === true) {
      const open = await gh.get<{ number: number }[]>(`repos/${repo}/pulls?state=open&head=${repo.split("/")[0]}:${UPGRADE_BRANCH}`);
      const number = open[0]?.number;
      if (number === undefined) {
        say("There is no open upgrade pull request to close.");
        return 0;
      }
      await closeUpgradePr(gh, number, installedVersion(root) ?? "the newest");
      say(`Closed upgrade pull request #${number}: it is not needed any more.`);
      return 0;
    }
    const bodyFile = args["body-file"];
    if (typeof bodyFile !== "string") return usage();
    const base = typeof args["base"] === "string" ? args["base"] : await gh.defaultBranch();
    const result = await openOrUpdateUpgradePr({ gh, base, body: readFileSync(resolve(bodyFile), "utf8"), title: UPGRADE_TITLE });
    say(`${result.created ? "Opened" : "Updated"} upgrade pull request #${result.number}: ${result.url}`);
    say(result.autoMerge ? "It will merge by itself once it is approved and the checks pass." : `Auto-merge could not be switched on (${result.autoMergeWhy ?? "no reason given"}); the pull request says so.`);
    output("number", String(result.number));
    return 0;
  }
  return usage();
}
