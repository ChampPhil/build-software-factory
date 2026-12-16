import { renderShippedFile, type StateWorkflowUpdate } from "@bsf/shared";
import { GitHubHttpError, decodeBase64, type GitHubClient } from "./github";
import { explainFailure } from "./apply-settings";
import { missingPermissionMessage, permissionForRequest } from "./permissions";

/**
 * Finish a factory upgrade with the signed-in person's own token.
 *
 * The factory upgrades itself. The one thing it cannot do is write `.github/workflows/`: GitHub
 * does not give its app that permission, on purpose, so the app cannot change the rules it runs
 * under (GitHub's REST permissions table lists "Workflows: write" as the permission that
 * writing those files needs). A person's own sign-in can have it. This puts exactly the files the
 * release ships onto the factory's upgrade branch, where the policy check recognises them as the
 * factory's own, waits for the checks, and merges.
 */

export type UpdateStage = "reading" | "writing" | "checking" | "merging";

export type UpdateOutcome =
  | { readonly status: "done"; readonly pr: number; readonly url: string }
  | { readonly status: "open"; readonly pr: number; readonly url: string; readonly reason: string }
  | { readonly status: "nothing" }
  | { readonly status: "failed"; readonly message: string };

export interface UpdateOptions {
  readonly onStage?: (s: UpdateStage) => void;
  readonly sleep?: (ms: number) => Promise<void>;
  readonly pollMs?: number;
  readonly waitMs?: number;
}

const BRANCH = "factory/update";

function toBase64(text: string): string {
  const bytes = new TextEncoder().encode(text);
  let bin = "";
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin);
}

interface CheckRun { readonly name: string; readonly status: string; readonly conclusion: string | null }

export async function applyWorkflowUpdate(client: GitHubClient, pending: StateWorkflowUpdate, opts: UpdateOptions = {}): Promise<UpdateOutcome> {
  const stage = opts.onStage ?? (() => undefined);
  const sleep = opts.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const pollMs = opts.pollMs ?? 4000;
  const waitMs = opts.waitMs ?? 180_000;
  const repo = client.repo;
  try {
    stage("reading");
    const base = await client.defaultBranch();
    const tip = (await client.get<{ object: { sha: string } }>(`repos/${repo}/git/ref/heads/${encodeURIComponent(base)}`)).object.sha;

    // Only files named like the factory's own workflows, and only ones the release ships.
    const next: { path: string; text: string; sha: string | null }[] = [];
    for (const path of pending.files) {
      const name = /^\.github\/workflows\/(factory-[\w.-]+\.ya?ml)$/.exec(path)?.[1];
      if (name === undefined) continue;
      const shipped = await client.get<{ content?: string }>(`repos/${pending.upstream}/contents/cli/assets/workflows/${name}?ref=${encodeURIComponent(pending.ref)}`);
      if (shipped.content === undefined) continue;
      const current = await client.textFromRepo(path, base);
      const text = renderShippedFile(decodeBase64(shipped.content).replace(/\r\n/g, "\n"), { upstream: pending.upstream, defaultBranch: base, current: current?.text ?? null });
      if (current !== null && current.text.replace(/\r\n/g, "\n") === text) continue;
      next.push({ path, text, sha: current?.sha ?? null });
    }
    if (next.length === 0) return { status: "nothing" };

    stage("writing");
    const open = await client.get<{ number: number; html_url: string; head: { sha: string } }[]>(`repos/${repo}/pulls?state=open&head=${encodeURIComponent(`${repo.split("/")[0]}:${BRANCH}`)}`);
    let pr = open[0] ?? null;
    if (pr === null) {
      // A branch left behind by an earlier upgrade is moved to where the default branch is now.
      const exists = await client.get(`repos/${repo}/git/ref/heads/${BRANCH}`).then(() => true, () => false);
      if (exists) await client.send("PATCH", `repos/${repo}/git/refs/heads/${BRANCH}`, { sha: tip, force: true });
      else await client.send("POST", `repos/${repo}/git/refs`, { ref: `refs/heads/${BRANCH}`, sha: tip });
    }
    for (const f of next) {
      // The file as it is on the branch, because the branch may already carry the runner half of the upgrade.
      const onBranch = await client.textFromRepo(f.path, BRANCH);
      await client.send("PUT", `repos/${repo}/contents/${encodeURI(f.path)}`, {
        message: `Update ${f.path.split("/").pop()} to ${pending.version}`, branch: BRANCH,
        ...(onBranch?.sha !== undefined ? { sha: onBranch.sha } : {}), content: toBase64(f.text),
      });
    }
    if (pr === null) {
      const made = await client.send<{ number: number; html_url: string; head: { sha: string } }>("POST", `repos/${repo}/pulls`, {
        title: `Update the factory's workflows to ${pending.version}`, head: BRANCH, base,
        body: [
          `## Update the factory's workflows to ${pending.version}`,
          "",
          "The factory updated everything else by itself. These workflow files are the last part, and GitHub only lets a person change them.",
          "",
          ...next.map((f) => `- \`${f.path}\``),
          "",
          "Every file is exactly what the factory's release ships, so the factory's check passes it by itself.",
        ].join("\n"),
      });
      pr = made;
    }
    const url = pr.html_url;
    const head = (await client.get<{ head: { sha: string } }>(`repos/${repo}/pulls/${pr.number}`)).head.sha;

    stage("checking");
    const deadline = Date.now() + waitMs;
    let verdict: "success" | "failure" | "waiting" = "waiting";
    while (Date.now() < deadline) {
      const runs = (await client.get<{ check_runs: CheckRun[] }>(`repos/${repo}/commits/${head}/check-runs?per_page=100`)).check_runs;
      if (runs.length > 0 && runs.every((r) => r.status === "completed")) {
        verdict = runs.every((r) => ["success", "neutral", "skipped"].includes(r.conclusion ?? "")) ? "success" : "failure";
        break;
      }
      await sleep(pollMs);
    }
    if (verdict === "failure") return { status: "open", pr: pr.number, url, reason: "The factory's check did not pass this. It stays open on GitHub for a person to look at." };
    if (verdict === "waiting") return { status: "open", pr: pr.number, url, reason: "The factory's checks are still running. It is open on GitHub and can be merged once they pass." };

    stage("merging");
    try {
      await client.send("PUT", `repos/${repo}/pulls/${pr.number}/merge`, { merge_method: "squash" });
    } catch (e) {
      if (e instanceof GitHubHttpError && (e.status === 405 || e.status === 409 || e.status === 422)) {
        return { status: "open", pr: pr.number, url, reason: "The checks passed, but GitHub wants more before it merges (a review or the merge queue). It is open on GitHub." };
      }
      throw e;
    }
    await client.send("DELETE", `repos/${repo}/git/refs/heads/${BRANCH}`).catch(() => undefined);
    return { status: "done", pr: pr.number, url };
  } catch (e) {
    if (e instanceof GitHubHttpError && (e.status === 403 || e.status === 404) && e.rate === null) {
      const need = permissionForRequest(e.method, e.path);
      const workflows = e.path.includes("/contents/.github/workflows/");
      if (workflows && need !== null) return { status: "failed", message: `${missingPermissionMessage(need)} The factory cannot do this step for you: GitHub does not let its app change workflow files.` };
    }
    if (e instanceof GitHubHttpError && e.rate === null && (e.status === 403 || e.status === 404)) {
      return { status: "failed", message: "Your sign-in is not allowed to change the factory's workflow files. Sign in with GitHub again and accept the new permission, or use a token with \"Workflows: Read and write\"." };
    }
    return { status: "failed", message: explainFailure(e) };
  }
}
