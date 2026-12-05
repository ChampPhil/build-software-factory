import { execFile } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

/**
 * Read a factory ref over git instead of the REST API.
 *
 * Every read of the data ref cost up to four REST requests (ref, commit, tree,
 * blob), and a command that reads every step record cost one per record: on a
 * factory with 199 of them `bsf budget minutes` alone made 203, after every
 * run. The installation's 5,000 an hour ran out, and the budget could not
 * settle. A git fetch carries the same bytes and is not counted against it.
 * Writes stay on the API, where the non-forced ref update is the
 * compare-and-swap.
 */

export interface GitTreeEntry {
  readonly path: string;
  readonly mode: string;
  readonly type: "blob" | "tree" | "commit";
  readonly sha: string;
}

export interface GitRemote {
  readonly url: string;
  readonly token: () => Promise<string | undefined>;
}

const MAX_BUFFER = 64 * 1024 * 1024;

export class GitData {
  private dir: Promise<string> | null = null;
  private fetching: Promise<unknown> = Promise.resolve();

  constructor(private readonly remote: GitRemote) {}

  /** The commit the ref points at on the remote now, fetched; null when there is no such ref. */
  async head(ref: string): Promise<string | null> {
    return this.inTurn(async () => {
      try {
        await this.git(["fetch", "--quiet", "--no-tags", "--depth=1", this.remote.url, `+${ref}:${ref}`]);
      } catch (e) {
        if (/couldn't find remote ref/i.test((e as Error).message)) return null;
        throw e;
      }
      return (await this.git(["rev-parse", ref])).trim();
    });
  }

  /** A commit's tree, every entry under it. */
  async tree(commit: string): Promise<{ readonly sha: string; readonly tree: readonly GitTreeEntry[] }> {
    await this.have(commit);
    const sha = (await this.git(["rev-parse", `${commit}^{tree}`])).trim();
    const listing = await this.git(["ls-tree", "-r", "-z", "--full-tree", commit]);
    const tree = listing.split("\0").flatMap((line) => {
      const m = /^(\d+) (blob|tree|commit) ([0-9a-f]+)\t([\s\S]+)$/.exec(line);
      return m === null ? [] : [{ mode: m[1]!, type: m[2] as GitTreeEntry["type"], sha: m[3]!, path: m[4]! }];
    });
    return { sha, tree };
  }

  /** A blob's text. Throws when it has not been fetched. */
  async blob(sha: string): Promise<string> {
    return this.git(["cat-file", "blob", sha]);
  }

  /** Fetch a commit this copy does not hold, such as one just written through the API. */
  private async have(commit: string): Promise<void> {
    await this.inTurn(async () => {
      try {
        await this.git(["cat-file", "-e", `${commit}^{tree}`]);
      } catch {
        await this.git(["fetch", "--quiet", "--no-tags", "--depth=1", this.remote.url, commit]);
      }
    });
  }

  /** One fetch at a time: two into one repository collide on its locks. */
  private inTurn<T>(work: () => Promise<T>): Promise<T> {
    const next = this.fetching.then(work, work);
    this.fetching = next.catch(() => undefined);
    return next;
  }

  private repository(): Promise<string> {
    this.dir ??= (async () => {
      const dir = mkdtempSync(join(tmpdir(), "bsf-data-"));
      process.once("exit", () => {
        try {
          rmSync(dir, { recursive: true, force: true });
        } catch {
          /* the runner's temp directory is discarded anyway */
        }
      });
      await run(["init", "--bare", "--quiet", dir], process.env);
      return dir;
    })();
    return this.dir;
  }

  private async git(args: readonly string[]): Promise<string> {
    const dir = await this.repository();
    const env: NodeJS.ProcessEnv = { ...process.env, GIT_TERMINAL_PROMPT: "0" };
    const token = await this.remote.token();
    if (token !== undefined && token !== "" && /^https?:/.test(this.remote.url)) {
      // Through the environment, so the token is in no argument list or file.
      env["GIT_CONFIG_COUNT"] = "1";
      env["GIT_CONFIG_KEY_0"] = "http.extraheader";
      env["GIT_CONFIG_VALUE_0"] = `AUTHORIZATION: basic ${Buffer.from(`x-access-token:${token}`).toString("base64")}`;
    }
    return run(["--git-dir", dir, ...args], env);
  }
}

function run(args: readonly string[], env: NodeJS.ProcessEnv): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile("git", [...args], { env, maxBuffer: MAX_BUFFER, timeout: 120_000, encoding: "utf8" }, (err, stdout, stderr) => {
      if (err === null) resolve(stdout);
      else reject(new Error(`git ${args.find((a) => ["init", "fetch", "rev-parse", "ls-tree", "cat-file"].includes(a)) ?? ""} failed: ${stderr.trim() || err.message}`));
    });
  });
}
