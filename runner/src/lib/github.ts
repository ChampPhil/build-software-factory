import { spawn } from "node:child_process";
import { GitData } from "./gitdata.js";

/**
 * Run a command with something on its stdin.
 *
 * `promisify(execFile)` has no `input` option — only the *Sync* variants and
 * `spawn` do. Passing one is silently ignored, so `gh api --input -` sat
 * waiting on a stdin that was never written and the proxy eventually returned
 * "Reading the request body timed out". Every POST, PATCH and PUT with a body
 * went out empty, `reportCheck` included, which is how every gate tells
 * GitHub its verdict. A cast on the options object had hidden the type error.
 */
let apiCalls = 0;
/** How many `gh` calls this process has made, for the "api calls" line (fix 2). */
export function apiCallCount(): number {
  return apiCalls;
}

function execWithInput(
  file: string,
  args: readonly string[],
  opts: {
    readonly env: NodeJS.ProcessEnv;
    /** Written to the child's stdin, which is then closed. */
    readonly input: string;
    readonly maxBuffer: number;
    /** Killed after this long. Default fifteen minutes. */
    readonly timeoutMs?: number;
  },
): Promise<{ stdout: string }> {
  if (file === "gh") apiCalls++;
  return new Promise((resolve, reject) => {
    const child = spawn(file, [...args], { env: opts.env, stdio: ["pipe", "pipe", "pipe"] });
    // A child that waits on stdin forever would hold a workflow job open
    // until the job's own limit, which is the whole budget rather than one
    // request. Nothing here reads stdin after the body.
    let killed = false;
    const timer = setTimeout(
      () => {
        killed = true;
        child.kill("SIGKILL");
        // Rejected here rather than waiting for `close`: that fires only once
        // every stdio pipe is closed, and a killed shell can leave a child
        // holding one open, which would make the timeout itself hang.
        reject(new Error(`${file} did not finish in time and was killed`));
      },
      opts.timeoutMs ?? 15 * 60 * 1000,
    );
    let stdout = "";
    let stderr = "";
    let overflow = false;
    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stdout.on("data", (d: string) => {
      if (stdout.length + d.length > opts.maxBuffer) overflow = true;
      else stdout += d;
    });
    child.stderr.on("data", (d: string) => {
      stderr += d.slice(0, 8192);
    });
    child.on("error", (err) => {
      clearTimeout(timer);
      reject(err);
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      // Already rejected by the timeout; a settled promise ignores this.
      if (killed) return;
      if (overflow) reject(new Error(`output exceeded ${opts.maxBuffer} bytes`));
      else if (code === 0) resolve({ stdout });
      // stdout too: `gh api -i` prints a 304's head and still exits non-zero.
      else reject(Object.assign(new Error(stderr.trim() || `${file} exited ${String(code)}`), { stderr, stdout }));
    });
    // EPIPE if the child exits before reading it all, which is not an error
    // here: it already has what it needs, or it failed for its own reasons.
    child.stdin.on("error", () => undefined);
    child.stdin.end(opts.input);
  });
}

/**
 * A thin GitHub REST client, run through the `gh` CLI so it inherits whatever
 * credentials the job was given.
 *
 * REST only, deliberately: `gh`'s higher-level commands (`gh pr view`,
 * `gh repo view`) go through GraphQL, which some tokens and networks allow
 * while refusing the other, and the factory's jobs mint narrowly-scoped
 * tokens where that difference bites.
 */

export interface GitHubOptions {
  /** How long a single `gh` call may take. Default fifteen minutes. */
  readonly timeoutMs?: number;
  readonly repo: string; // owner/name
  readonly token?: string;
  /** Asked before each call, for a process that outlives one token's hour. */
  readonly tokenFrom?: () => Promise<string>;
  /**
   * The most this client waits for a spent rate limit in any hour, all its
   * calls together, before they fail. Default BSF_RATE_LIMIT_WAIT_SEC, else
   * fifteen minutes in Actions and none elsewhere.
   */
  readonly rateLimitWaitMs?: number;
  /**
   * Where the data ref is read over git, which the rate limit does not count.
   * Default this repository in Actions, and nowhere elsewhere.
   */
  readonly gitRemote?: string;
  /** For tests: how to wait. */
  readonly sleep?: (ms: number) => Promise<void>;
}

/** GitHub's words for a spent primary limit and for a secondary one. */
export function rateLimited(text: string): "primary" | "secondary" | null {
  if (/secondary rate limit|abuse detection/i.test(text)) return "secondary";
  if (/API rate limit exceeded/i.test(text)) return "primary";
  return null;
}

/** GitHub's own "something broke on our side" answers, which usually pass on the next try. */
export function transientServerError(text: string): boolean {
  return /\(HTTP (500|502|503|504)\)|\bHTTP (500|502|503|504)\b/.test(text);
}

/**
 * Whether asking again could do the thing twice. A read, or a PUT, PATCH or
 * DELETE, gives the same result the second time; a POST (a comment, a new
 * check run) can be applied when the answer was lost, so it is never repeated here.
 */
export function safeToRepeat(args: readonly string[]): boolean {
  const at = args.findIndex((a) => a === "-X" || a === "--method");
  const method = at >= 0 ? (args[at + 1] ?? "GET").toUpperCase() : args.some((a) => ["-f", "-F", "--field", "--raw-field", "--input"].includes(a)) ? "POST" : "GET";
  return method !== "POST";
}

/** Whether GitHub answered that the thing is not there, which is an answer; anything else is not. */
export function notFound(e: unknown): boolean {
  const said = e instanceof Error ? e.message : String(e);
  return rateLimited(said) === null && /HTTP 404|\bNot Found\b|\b404\b/.test(said);
}

export class GitHubError extends Error {
  constructor(
    readonly path: string,
    readonly detail: string,
  ) {
    super(`GitHub request failed: ${path}\n${detail}`);
    this.name = "GitHubError";
  }
}

export interface ConditionalResponse<T> {
  /** 200 with a body, or 304 when nothing changed. */
  readonly status: number;
  /** Pass back on the next call. Absent when the response carried none. */
  readonly etag?: string;
  /**
   * Seconds GitHub asks you to wait before polling this endpoint again, from
   * its `x-poll-interval` header. Honour it: it is how GitHub asks for room
   * without returning an error.
   */
  readonly pollAfter?: number;
  /** Absent on a 304 — there is nothing new, so the caller keeps what it had. */
  readonly body?: T;
}

/**
 * Split `gh api -i` output into headers and body.
 *
 * The CLI prints the status line, then headers, then a blank line, then the
 * body. A 304 ends at the blank line.
 */
export function parseConditional<T>(raw: string): ConditionalResponse<T> {
  const text = raw.replace(/\r\n/g, "\n");
  const split = text.indexOf("\n\n");
  const head = split < 0 ? text : text.slice(0, split);
  const body = split < 0 ? "" : text.slice(split + 2).trim();
  const lines = head.split("\n");

  const status = Number(/\s(\d{3})\s?/.exec(lines[0] ?? "")?.[1] ?? 0);
  const header = (name: string): string | undefined => {
    const want = `${name.toLowerCase()}:`;
    for (const l of lines.slice(1)) {
      if (l.toLowerCase().startsWith(want)) return l.slice(want.length).trim();
    }
    return undefined;
  };

  const etag = header("etag");
  const poll = Number(header("x-poll-interval") ?? NaN);
  return {
    status,
    ...(etag === undefined ? {} : { etag }),
    ...(Number.isFinite(poll) && poll > 0 ? { pollAfter: poll } : {}),
    // A 304 has no body, and a 200 whose body will not parse is a response we
    // cannot use — treat it as nothing new rather than crashing the loop.
    ...(status === 200 && body !== ""
      ? (() => {
          try {
            return { body: JSON.parse(body) as T };
          } catch {
            return {};
          }
        })()
      : {}),
  };
}

/** Under this many requests left, a rollup would stop partway. */
export const QUOTA_FLOOR = 400;

export class GitHub {
  /**
   * Wait until the hour has room again, when it has next to none. Reading
   * `rate_limit` does not count against it. Never fails: a limit that cannot
   * be read is not waited for, and the work that follows says what is wrong.
   */
  async waitForQuota(floor: number = QUOTA_FLOOR): Promise<string> {
    const sleep = this.opts.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
    try {
      const { resources } = await this.get<{ resources: { core: { remaining: number; reset: number } } }>("rate_limit");
      const { remaining, reset } = resources.core;
      if (remaining >= floor) return `${remaining} requests left this hour`;
      // The limit's window is an hour, so no honest reset is further off.
      const ms = Math.min(Math.max(0, reset * 1000 - Date.now()) + 5_000, 3_660_000);
      process.stdout.write(`${remaining} requests left; waiting ${Math.round(ms / 1000)}s for the reset\n`);
      await sleep(ms);
      return "the limit has reset";
    } catch (e) {
      return `the rate limit could not be read: ${e instanceof Error ? e.message.split("\n")[0] : String(e)}`;
    }
  }

  constructor(private readonly opts: GitHubOptions) {}

  /** The `owner/repo` this client acts on. */
  get repo(): string {
    return this.opts.repo;
  }

  /** Mint/resolve the current GitHub token (Factory App installation token or env token). */
  async accessToken(): Promise<string | undefined> {
    return (await this.env())["GH_TOKEN"] ?? process.env["GITHUB_TOKEN"];
  }

  /** Waits already spent on the rate limit, so many calls cannot each wait the whole allowance. */
  private readonly waits: { at: number; ms: number }[] = [];
  private mirror: GitData | null | undefined;

  /** The data ref read over git, or null when this client reads it through the API. */
  gitData(): GitData | null {
    if (this.mirror !== undefined) return this.mirror;
    const env = process.env;
    const inActions = env["GITHUB_ACTIONS"] === "true" && env["VITEST"] === undefined && env["BSF_DATA_OVER_GIT"] !== "0";
    const url = this.opts.gitRemote ?? (inActions ? `${env["GITHUB_SERVER_URL"] ?? "https://github.com"}/${this.opts.repo}.git` : undefined);
    this.mirror = url === undefined ? null : new GitData({ url, token: async () => (await this.env())["GH_TOKEN"] ?? env["GITHUB_TOKEN"] });
    return this.mirror;
  }

  /** Git could not be used: read through the API for the rest of this process. */
  dropGitData(why: string): void {
    this.mirror = null;
    process.stderr.write(`reading the data ref over git failed, so it is read through the API: ${why}\n`);
  }

  /**
   * Run `gh`, and when GitHub says the rate limit is spent, wait for it and
   * try again rather than failing halfway through a change. A busy factory
   * can spend an installation's 5,000 calls in an hour; a brainstorm that had
   * posted its question and then could not record it asked it twice, and the
   * conversation died. The reset time comes from `rate_limit`, which does not
   * count against the limit.
   */
  private async exec(args: readonly string[], input: string, maxBuffer: number): Promise<{ stdout: string }> {
    const set = process.env["BSF_RATE_LIMIT_WAIT_SEC"] ?? "";
    const budget =
      this.opts.rateLimitWaitMs ??
      (set !== "" && Number.isFinite(Number(set)) ? Number(set) * 1000 : process.env["GITHUB_ACTIONS"] === "true" ? 15 * 60_000 : 0);
    const sleep = this.opts.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
    let serverErrors = 0;
    for (let attempt = 0; ; attempt++) {
      try {
        const r = await execWithInput("gh", args, {
          env: await this.env(),
          input,
          maxBuffer,
          ...(this.opts.timeoutMs === undefined ? {} : { timeoutMs: this.opts.timeoutMs }),
        });
        return { stdout: String(r.stdout) };
      } catch (err) {
        const kind = rateLimited(errText(err));
        // GitHub itself failed (a 500 from its side): the same request, a few seconds later, almost always works.
        // The factory's own steps used to fail on one such answer and need a person to re-run them.
        if (kind === null && serverErrors < 3 && transientServerError(errText(err)) && safeToRepeat(args)) {
          serverErrors += 1;
          const ms = 2_000 * 2 ** (serverErrors - 1);
          process.stderr.write(`GitHub answered with a server error; trying again in ${ms / 1000}s (${serverErrors} of 3)\n`);
          await sleep(ms);
          attempt -= 1;
          continue;
        }
        const hourAgo = Date.now() - 3_600_000;
        const waited = this.waits.reduce((n, w) => n + (w.at > hourAgo ? w.ms : 0), 0);
        if (kind === null || waited >= budget || attempt >= 5) throw err;
        let ms = 60_000 * (attempt + 1);
        if (kind === "primary") {
          const reset = await execWithInput("gh", ["api", "rate_limit", "--jq", ".resources.core.reset"], { env: await this.env(), input: "", maxBuffer: 1024 })
            .then((r) => Number(String(r.stdout).trim()))
            .catch(() => Number.NaN);
          if (Number.isFinite(reset)) ms = Math.max(1_000, reset * 1000 - Date.now() + 2_000);
        }
        // A reset further off than this client may wait: waiting part of it
        // buys nothing, and holds the job open until its own timeout.
        if (kind === "primary" && ms > budget - waited) throw err;
        ms = Math.min(ms, budget - waited);
        if (ms <= 0) throw err;
        process.stderr.write(`GitHub's ${kind} rate limit is spent; waiting ${Math.round(ms / 1000)}s before trying again\n`);
        this.waits.push({ at: Date.now(), ms });
        await sleep(ms);
      }
    }
  }

  private async env(): Promise<NodeJS.ProcessEnv> {
    const env = { ...process.env };
    const token = this.opts.tokenFrom === undefined ? this.opts.token : await this.opts.tokenFrom();
    if (token !== undefined) env["GH_TOKEN"] = token;
    return env;
  }

  /** GET a REST path, paginating when asked. */
  async get<T>(path: string, { paginate = false }: { paginate?: boolean } = {}): Promise<T> {
    const args = ["api", path];
    if (paginate) args.push("--paginate", "--slurp");
    try {
      const { stdout } = await this.exec(args, "", 64 * 1024 * 1024);
      const parsed = JSON.parse(String(stdout)) as unknown;
      // --slurp wraps each page in an array; flatten one level.
      if (paginate && Array.isArray(parsed)) {
        return (parsed as unknown[]).flat() as T;
      }
      return parsed as T;
    } catch (err) {
      throw new GitHubError(path, errText(err));
    }
  }

  /**
   * GET with an ETag, so an unchanged resource costs nothing.
   *
   * GitHub's own guidance: "Making a conditional request does not count
   * against your primary rate limit if a 304 response is returned." That is
   * what makes watching a conversation viable. Polling an issue's comments
   * every two seconds would be 1,800 requests an hour against a 1,000-an-hour
   * budget; conditionally, only the polls that find a new comment cost
   * anything, and each of those is a real turn. The cost becomes proportional
   * to what happened rather than to how closely you watched.
   *
   * `gh api -i` prints the response headers before the body, which is the only
   * way to read an ETag back through the CLI. A 304 has no body.
   */
  async getConditional<T>(path: string, etag?: string): Promise<ConditionalResponse<T>> {
    const args = ["api", "-i", path];
    if (etag !== undefined && etag !== "") args.push("-H", `If-None-Match: ${etag}`);
    try {
      const { stdout } = await this.exec(args, "", 64 * 1024 * 1024);
      return parseConditional<T>(String(stdout));
    } catch (err) {
      // `gh api` exits non-zero on a 304, which is the answer a conditional
      // poll hopes for most of the time: "nothing new". It still prints the
      // response head with -i, so read that instead of failing the poll. A
      // conversation's `wait` died on its first quiet poll this way.
      const out = (err as { stdout?: string | Buffer }).stdout;
      if (out !== undefined && out !== null) {
        const res = parseConditional<T>(out.toString());
        if (res.status === 304) return res;
      }
      if (/\bHTTP 304\b/.test(errText(err))) return { status: 304, ...(etag === undefined || etag === "" ? {} : { etag }) };
      throw new GitHubError(path, errText(err));
    }
  }

  /** POST, PATCH or PUT a REST path with a JSON body. */
  async send<T>(method: "POST" | "PATCH" | "PUT" | "DELETE", path: string, body?: unknown): Promise<T> {
    const args = ["api", "-X", method, path];
    if (body !== undefined) args.push("--input", "-");
    try {
      // The body goes in on stdin rather than as -f pairs, so a value
      // containing a newline or a quote survives intact.
      const { stdout } = await this.exec(args, body === undefined ? "" : JSON.stringify(body), 16 * 1024 * 1024);
      const text = String(stdout).trim();
      return (text === "" ? {} : JSON.parse(text)) as T;
    } catch (err) {
      throw new GitHubError(path, errText(err));
    }
  }

  private get base(): string {
    return `repos/${this.opts.repo}`;
  }

  /* ------------------------------------------------------------- pull requests */

  /**
   * Mark a draft PR ready for review. REST has no endpoint for it, so this is
   * the one GraphQL call the runner makes.
   */
  async markReady(number: number): Promise<void> {
    const pr = await this.pull(number);
    if (!pr.draft || pr.node_id === undefined) return;
    await this.send("POST", "graphql", {
      query: "mutation($id: ID!) { markPullRequestReadyForReview(input: { pullRequestId: $id }) { pullRequest { isDraft } } }",
      variables: { id: pr.node_id },
    });
  }

  /** Put a pull request back into draft. REST has no endpoint for this either. */
  async markDraft(number: number): Promise<void> {
    const pr = await this.pull(number);
    if (pr.draft || pr.node_id === undefined) return;
    await this.send("POST", "graphql", {
      query: "mutation($id: ID!) { convertPullRequestToDraft(input: { pullRequestId: $id }) { pullRequest { isDraft } } }",
      variables: { id: pr.node_id },
    });
  }

  async pull(number: number): Promise<PullResponse> {
    return this.get<PullResponse>(`${this.base}/pulls/${number}`);
  }

  async pullFiles(number: number): Promise<readonly PullFile[]> {
    return this.get<PullFile[]>(`${this.base}/pulls/${number}/files?per_page=100`, { paginate: true });
  }

  async pullReviews(number: number): Promise<readonly ReviewResponse[]> {
    return this.get<ReviewResponse[]>(`${this.base}/pulls/${number}/reviews?per_page=100`, { paginate: true });
  }

  /* --------------------------------------------------------------- check runs */

  /** The check runs on a commit: name and conclusion, which is what the gates record. */
  async checkRunsFor(sha: string): Promise<readonly { name: string; conclusion: string | null }[]> {
    const r = await this.get<{ check_runs: { name: string; conclusion: string | null }[] }>(
      `${this.base}/commits/${sha}/check-runs?per_page=100`,
    );
    return r.check_runs.map((c) => ({ name: c.name, conclusion: c.conclusion }));
  }

  /** Report a gate's verdict as a check run, which is what a required check reads. */
  async reportCheck(opts: {
    readonly name: string;
    readonly headSha: string;
    /** "pending" leaves the check in progress (yellow): it waits on something, nothing is wrong. */
    readonly conclusion: "success" | "failure" | "neutral" | "skipped" | "pending";
    readonly title: string;
    readonly summary: string;
    readonly text?: string;
  }): Promise<void> {
    await this.send("POST", `${this.base}/check-runs`, {
      name: opts.name,
      head_sha: opts.headSha,
      ...(opts.conclusion === "pending"
        ? { status: "in_progress" }
        : { status: "completed", conclusion: opts.conclusion, completed_at: new Date().toISOString() }),
      output: {
        title: opts.title,
        // GitHub caps the summary at 65535 characters.
        summary: opts.summary.slice(0, 65000),
        ...(opts.text === undefined ? {} : { text: opts.text.slice(0, 65000) }),
      },
    });
  }

  /* ---------------------------------------------------------------- dispatches */

  /**
   * Start a workflow. With no ref, it runs on the repository's default branch.
   *
   * Seven callers used to pass a literal "main", so on any repository whose
   * default branch is anything else every dispatch the factory made failed.
   */
  async dispatchWorkflow(workflow: string, ref: string | undefined, inputs: Record<string, string>): Promise<void> {
    const on = ref ?? (await this.defaultBranch());
    await this.send("POST", `${this.base}/actions/workflows/${workflow}/dispatches`, { ref: on, inputs });
  }

  /* ------------------------------------------------------------------ contents */

  /** Read a file at a ref. The gates read policy.yaml from the default branch. */
  async fileAtRef(path: string, ref: string): Promise<string | null> {
    try {
      const res = await this.get<{ content?: string; encoding?: string }>(
        `${this.base}/contents/${encodeURI(path)}?ref=${encodeURIComponent(ref)}`,
      );
      if (res.content === undefined) return null;
      return Buffer.from(res.content, (res.encoding as BufferEncoding) ?? "base64").toString("utf8");
    } catch {
      return null;
    }
  }

  /**
   * Whether setup has finished: its PR, which adds the sandbox manifest, is
   * on the default branch. No only when GitHub says the file is not there.
   * Any other failure is thrown: read as "not yet", a spent rate limit told
   * a factory long since set up that its work waits for the setup PR.
   */
  async setupFinished(): Promise<boolean> {
    const branch = await this.defaultBranch();
    try {
      await this.get(`${this.base}/contents/.factory/sandbox/manifest.json?ref=${encodeURIComponent(branch)}`);
      return true;
    } catch (e) {
      if (notFound(e)) return false;
      throw e;
    }
  }

  async defaultBranch(): Promise<string> {
    const r = await this.get<{ default_branch: string }>(this.base);
    return r.default_branch;
  }

  async openPull(opts: {
    readonly title: string;
    readonly head: string;
    readonly base: string;
    readonly body: string;
  }): Promise<{ readonly number: number; readonly html_url: string }> {
    return this.send<{ number: number; html_url: string }>(`POST`, `${this.base}/pulls`, {
      title: opts.title,
      head: opts.head,
      base: opts.base,
      body: opts.body,
    });
  }

  /** The signed-in user, for recording who contributed. */
  async viewer(): Promise<string | null> {
    try {
      const r = await this.get<{ login?: string }>("user");
      return r.login ?? null;
    } catch {
      return null;
    }
  }
}

function errText(err: unknown): string {
  const e = err as { stderr?: string; stdout?: string; message?: string };
  return (e.stderr ?? e.stdout ?? e.message ?? String(err)).toString().trim();
}

/* ----------------------------------------------------------------- API shapes */

export interface PullResponse {
  readonly number: number;
  readonly node_id?: string;
  readonly draft: boolean;
  readonly head: { readonly sha: string; readonly ref?: string; readonly repo: { readonly full_name: string } | null };
  readonly base: { readonly ref: string; readonly sha?: string; readonly repo: { readonly full_name: string } };
  readonly user: { readonly login: string; readonly type: string };
  readonly author_association: string;
  readonly labels: readonly { readonly name: string }[];
  readonly title?: string;
  /** The description. Null when the PR has none. */
  readonly body?: string | null;
  /**
   * These four are only populated when a single PR is fetched, not in a list
   * response, and `mergeable` is null while GitHub is still computing it.
   */
  readonly mergeable_state?: string;
  readonly mergeable?: boolean | null;
  readonly updated_at?: string;
  readonly auto_merge?: unknown;
  /** "open" or "closed". */
  readonly state?: string;
  readonly merged?: boolean;
  readonly merged_at?: string | null;
}

export interface PullFile {
  readonly filename: string;
  readonly status: "added" | "modified" | "removed" | "renamed" | "copied" | "changed" | "unchanged";
  readonly previous_filename?: string;
  /** The file's unified diff; absent for binary files and very large diffs. */
  readonly patch?: string;
}

export interface ReviewResponse {
  readonly user: { readonly login: string; readonly type: string } | null;
  readonly author_association: string;
  readonly state: string;
  readonly submitted_at: string;
  readonly commit_id: string;
}

/**
 * The association to judge trust by. GitHub reports a private member of the
 * repo's organization as NONE or CONTRIBUTOR, even an owner, so an
 * association alone turns away the very people who own the repo. Where it
 * does not already grant trust, the person's actual permission on the repo
 * decides: write or above counts as a collaborator.
 */
export async function effectiveAssociation(
  gh: { repo: string; get<T>(path: string): Promise<T> },
  login: string,
  association: string,
  trusted: readonly string[],
): Promise<string> {
  if (trusted.includes(association) || /\[bot\]$/.test(login) || login === "" || login === "unknown") return association;
  try {
    const r = await gh.get<{ permission?: string; role_name?: string }>(
      `repos/${gh.repo}/collaborators/${encodeURIComponent(login)}/permission`,
    );
    const p = r.role_name ?? r.permission ?? "none";
    return ["admin", "maintain", "write"].includes(p) ? "COLLABORATOR" : association;
  } catch {
    return association;
  }
}


/**
 * Close a factory PR and say why first. Every path that closes one goes
 * through here, so nobody finds a PR gone with no explanation.
 */
export async function closePullWithReason(gh: GitHub, pr: number, text: string): Promise<boolean> {
  await gh.send("POST", `repos/${gh.repo}/issues/${pr}/comments`, { body: text }).catch(() => undefined);
  return gh.send("PATCH", `repos/${gh.repo}/pulls/${pr}`, { state: "closed" }).then(
    () => true,
    () => false,
  );
}
