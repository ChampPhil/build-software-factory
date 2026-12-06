import type { GitHub } from "./github.js";
import type { GitData } from "./gitdata.js";
import type { Loader } from "./config.js";

/**
 * Read and write the factory's data refs.
 *
 * The factory's own files live at `refs/factory/data` and `refs/factory/media`
 * — refs outside `refs/heads/`, so they are not branches, do not appear in the
 * branch list, and a push to them starts no `push` workflow (doc 07). A team
 * CI that runs `on: push` would otherwise run on every factory write.
 *
 * Writes go through the Git Data API rather than `git push`, because the
 * workflows that write data have no checkout of the data ref and a GitHub App
 * token cannot push to a ref it has no checkout for. In Actions the data ref
 * is read over git (gitdata.ts), which the API's rate limit does not count.
 *
 * One commit per write, with the parent read at the start of the write: if
 * another writer moved the ref in between, the update is rejected and the
 * caller retries against the new head. Refs are updated without force, so a
 * concurrent write is never silently overwritten.
 */

export const DATA_REF = "refs/factory/data";
export const MEDIA_REF = "refs/factory/media";

interface RefResponse {
  readonly object: { readonly sha: string };
}
interface CommitResponse {
  readonly sha: string;
  readonly tree: { readonly sha: string };
}
interface TreeResponse {
  readonly sha: string;
  readonly truncated?: boolean;
  readonly tree: readonly TreeEntry[];
}
interface TreeEntry {
  readonly path: string;
  readonly mode: string;
  readonly type: "blob" | "tree" | "commit";
  readonly sha: string | null;
  readonly size?: number;
}
interface BlobResponse {
  readonly content: string;
  readonly encoding: string;
}

/** A file to write, or — with `content: null` — to delete. */
export interface Change {
  readonly path: string;
  readonly content: string | null;
  /** "base64": content is already base64 (an image, a clip), stored as its bytes. */
  readonly encoding?: "utf8" | "base64";
}

export class RefMoved extends Error {
  constructor(public readonly ref: string) {
    super(`${ref} moved while this write was in flight`);
    this.name = "RefMoved";
  }
}

/** A write whose check is still to come: what it wrote, and how to make it again. */
interface Unchecked {
  readonly store: DataRefStore;
  readonly sha: string;
  readonly at: number;
  readonly paths: readonly string[];
  readonly redo: () => Promise<unknown>;
}

const unchecked: Unchecked[] = [];
let later = false;
/** A ref that keeps losing writes is not one to keep writing to. */
const MAX_REMADE = 24;

/**
 * Checking that a write stayed on the ref takes 15 seconds. A command someone
 * is waiting on answers first and checks after: each verified write returns as
 * soon as it lands, and `checkWrites` confirms them all before the command ends.
 */
export function checkWritesLater(on = true): void {
  later = on;
}

/**
 * Make a dropped write again, and with it every write still unchecked that
 * touched the same paths, in order. None of them is checked there and then:
 * each joins the queue as a new write. Checking them one at a time, 15 seconds
 * each, held a conversation's loop for over two minutes, and the person's
 * agreement to the build sat unread all that while.
 */
async function makeAgain(first: Unchecked): Promise<number> {
  const paths = new Set(first.paths);
  const again = [first];
  for (let i = 0; i < unchecked.length; ) {
    const w = unchecked[i]!;
    if (!w.paths.some((p) => paths.has(p))) {
      i++;
      continue;
    }
    for (const p of w.paths) paths.add(p);
    again.push(...unchecked.splice(i, 1));
  }
  process.stderr.write(`a write to ${first.paths.join(", ")} was dropped from the ref; making it again\n`);
  const was = later;
  later = true;
  try {
    for (const w of again) await w.redo();
  } finally {
    later = was;
  }
  return again.length;
}

/** Make again whatever was dropped. `dueOnly` never waits. */
export async function checkWrites(opts: { readonly dueOnly?: boolean } = {}): Promise<void> {
  let remade = 0;
  while (unchecked.length > 0) {
    const w = unchecked[0]!;
    if (opts.dueOnly === true && Date.now() < w.at + (w.store.verifyDelaysMs.at(-1) ?? 0)) return;
    unchecked.shift();
    if (!(await w.store.lost(w.sha, w.at))) continue;
    if (remade >= MAX_REMADE) throw new Error(`writes to ${w.paths.join(", ")} keep being dropped from the ref`);
    remade += await makeAgain(w);
  }
}

/**
 * What was just read says less than this command wrote: a write was dropped,
 * and someone is waiting on it. Make again what is gone from the ref now,
 * without sitting out any check; what is made again is checked later like any
 * other write.
 */
export async function redoDroppedNow(): Promise<void> {
  for (const w of [...unchecked]) {
    if (!unchecked.includes(w) || !(await w.store.gone(w.sha))) continue;
    unchecked.splice(unchecked.indexOf(w), 1);
    await makeAgain(w);
  }
}

const caches = new WeakMap<GitHub, { trees: Map<string, Promise<TreeResponse>>; blobs: Map<string, string> }>();

function cacheOf(gh: GitHub): { trees: Map<string, Promise<TreeResponse>>; blobs: Map<string, string> } {
  let c = caches.get(gh);
  if (c === undefined) caches.set(gh, (c = { trees: new Map(), blobs: new Map() }));
  return c;
}

export class DataRefStore implements Loader {
  constructor(
    private readonly gh: GitHub,
    private readonly ref: string = DATA_REF,
  ) {}

  /**
   * While pinned, `head()` answers from the commit pinned instead of asking
   * GitHub, so a command that reads many files (intake, rollup) pays for the
   * ref lookup once, not once per read (fix 2). A write moves the pin to its
   * own commit; a write that finds the ref moved re-pins before retrying.
   */
  private pinned: string | null | undefined = undefined;

  /** Look the head up once and answer every read from it until `unpin()`. */
  async pin(): Promise<string | null> {
    this.pinned = await this.fetchHead();
    return this.pinned;
  }

  unpin(): void {
    this.pinned = undefined;
  }

  /** The commit the ref points at, or null when the ref does not exist yet. */
  async head(): Promise<string | null> {
    return this.pinned !== undefined ? this.pinned : this.fetchHead();
  }

  /**
   * Always asks GitHub: the compare-and-swap checks need the real head. Null
   * only when there is no such ref: any other failure is thrown, because
   * "nothing there" read from a refused request makes a command skip its work
   * without a word.
   */
  private async fetchHead(): Promise<string | null> {
    const git = this.git();
    if (git !== null) {
      try {
        return await git.head(this.ref);
      } catch (e) {
        this.gh.dropGitData((e as Error).message);
      }
    }
    try {
      const r = await this.gh.get<RefResponse>(`${this.base}/git/ref/${this.shortRef}`);
      return r.object.sha;
    } catch (e) {
      const said = e instanceof Error ? e.message : String(e);
      if (/\b404\b|Not Found|HTTP 409|Git Repository is empty/i.test(said)) return null;
      throw e;
    }
  }

  /** The data ref over git, when this client reads it so. Media stays on the API: a fetch would carry every recording. */
  private git(): GitData | null {
    return this.ref === DATA_REF && typeof this.gh.gitData === "function" ? this.gh.gitData() : null;
  }

  private get base(): string {
    // Spelled out rather than left to gh's `{owner}/{repo}` placeholders,
    // which resolve from the checkout's git remote: the data-writing
    // workflows do not all have one.
    return `repos/${this.gh.repo}`;
  }

  private get shortRef(): string {
    return this.ref.replace(/^refs\//, "");
  }

  /** Every path on the ref, or the subset under a prefix. */
  async list(prefix = ""): Promise<readonly string[]> {
    const head = await this.head();
    if (head === null) return [];
    const tree = await this.treeOf(head);
    const paths = tree.tree.filter((e) => e.type === "blob").map((e) => e.path);
    // A tree over GitHub's entry limit comes back truncated. Saying so beats
    // silently returning a short list that a caller would read as "no more".
    if (tree.truncated === true) {
      throw new Error(
        `${this.ref} has more entries than one tree listing returns. ` +
          `Run the monthly rollup squash, or read a narrower prefix.`,
      );
    }
    return prefix === "" ? paths : paths.filter((p) => p.startsWith(prefix));
  }

  /** One file's text, or null when it is not on the ref. */
  async read(path: string): Promise<string | null> {
    const head = await this.head();
    const text = head === null ? null : await this.readAt(head, path);
    this.lastRead.set(path, text);
    return text;
  }

  /**
   * What this store last read at a path: the base a caller's change was made
   * from, so a write can be merged with whatever landed in between rather
   * than overwrite it. Undefined when this store never read it.
   */
  baseOf(path: string): string | null | undefined {
    return this.lastRead.get(path);
  }

  /** Record what a commit wrote, as the base for this store's next change. */
  wrote(path: string, text: string | null): void {
    this.lastRead.set(path, text);
  }

  private readonly lastRead = new Map<string, string | null>();

  /** One file's text as of a given commit on this ref. */
  async readAt(commit: string, path: string): Promise<string | null> {
    const tree = await this.treeOf(commit);
    const entry = tree.tree.find((e) => e.path === path && e.type === "blob");
    if (entry?.sha === undefined || entry.sha === null) return null;
    const cached = this.blobs.get(entry.sha);
    if (cached !== undefined) return cached;
    const text = await this.blobText(entry.sha);
    this.blobs.set(entry.sha, text);
    return text;
  }

  private async blobText(sha: string): Promise<string> {
    const local = await this.git()?.blob(sha).catch(() => null);
    if (typeof local === "string") return local;
    const blob = await this.gh.get<BlobResponse>(`${this.base}/git/blobs/${sha}`);
    return blob.encoding !== "base64" ? blob.content : Buffer.from(blob.content, "base64").toString("utf8");
  }

  // Commits and blobs never change once written, so one command reads each
  // at most once, whichever store asked. Without this every read cost four API
  // calls, and a rollup reading every run and work item ran an App
  // installation out of its hourly limit. The ref's head is still read each
  // time: other writers move it.
  private get trees(): Map<string, Promise<TreeResponse>> {
    return cacheOf(this.gh).trees;
  }
  private get blobs(): Map<string, string> {
    return cacheOf(this.gh).blobs;
  }

  /**
   * Read every file under these prefixes, a hundred to a request. A command
   * that reads a month of records one request at a time spends hundreds of the
   * installation's 5,000 an hour, and the factory then stands still until the
   * hour turns. What cannot be read this way is read one by one, as before.
   */
  async preload(prefixes: readonly string[]): Promise<void> {
    // Over git the files come with the fetch, and cost no request.
    if (this.git() !== null) return;
    const head = await this.head();
    if (head === null) return;
    const tree = await this.treeOf(head);
    const want = tree.tree.flatMap((e) => (e.type === "blob" && e.sha !== null && !this.blobs.has(e.sha) && prefixes.some((p) => e.path.startsWith(p)) ? [e.sha] : []));
    const [owner, name] = this.gh.repo.split("/");
    for (let i = 0; i < want.length; i += 100) {
      const slice = want.slice(i, i + 100);
      const query = `query($owner:String!,$name:String!){repository(owner:$owner,name:$name){${slice.map((sha, k) => `b${k}:object(oid:"${sha}"){... on Blob{text isTruncated isBinary}}`).join(" ")}}}`;
      type Blob = { text: string | null; isTruncated: boolean; isBinary: boolean | null } | null;
      const r = await this.gh.send<{ data?: { repository?: Record<string, Blob> } }>("POST", "graphql", { query, variables: { owner, name } }).catch(() => null);
      if (r === null) return;
      slice.forEach((sha, k) => {
        const b = r.data?.repository?.[`b${k}`];
        if (typeof b?.text === "string" && !b.isTruncated && b.isBinary !== true) this.blobs.set(sha, b.text);
      });
    }
  }

  private treeOf(commit: string): Promise<TreeResponse> {
    let t = this.trees.get(commit);
    if (t === undefined) {
      t = (async () => {
        const local = await this.git()?.tree(commit).catch(() => null);
        if (local) return local;
        const c = await this.gh.get<CommitResponse>(`${this.base}/git/commits/${commit}`);
        return this.gh.get<TreeResponse>(`${this.base}/git/trees/${c.tree.sha}?recursive=1`);
      })();
      t.catch(() => this.trees.delete(commit));
      this.trees.set(commit, t);
    }
    return t;
  }

  /**
   * Write a set of files as one commit. Throws RefMoved if another writer got
   * there first, so the caller can re-read and retry rather than clobber.
   */
  async commit(changes: readonly Change[], message: string, onParent?: string | null): Promise<string> {
    if (changes.length === 0) throw new Error("nothing to commit");
    // With onParent the commit is made on the head the caller read from, so
    // if anyone wrote since, the non-forced ref update fails and the caller
    // re-reads: a true compare-and-swap. Without it, the head is looked up
    // here, which suits writes merged after the fact (the ledger) but not
    // one computed from a value that may already be stale.
    const parent = onParent === undefined ? await this.fetchHead() : onParent;
    const baseTree = parent === null ? null : await this.treeOf(parent);
    // A delete is only sent for a path the parent holds. GitHub rejects a
    // tree whose null-sha entry names a path missing from base_tree (422,
    // BadObjectState), so "remove X" from a run that never wrote X, or a
    // re-run of a step that already removed it, used to crash the step that
    // decides what happens after the verdict. Removing what is not there is
    // already done, so it is dropped rather than sent.
    const present = new Set((baseTree?.tree ?? []).filter((e) => e.type === "blob").map((e) => e.path));

    const entries: Record<string, unknown>[] = [];
    for (const c of changes) {
      if (c.content === null) {
        if (!present.has(c.path)) continue;
        entries.push({ path: c.path, mode: "100644", type: "blob", sha: null });
        continue;
      }
      const blob = await this.gh.send<{ sha: string }>("POST", `${this.base}/git/blobs`, {
        // Binary content arrives base64 already. Encoding it again stored
        // every screenshot as base64 text, which no browser can show.
        content: c.encoding === "base64" ? c.content : Buffer.from(c.content, "utf8").toString("base64"),
        encoding: "base64",
      });
      entries.push({ path: c.path, mode: "100644", type: "blob", sha: blob.sha });
    }

    // Every change was a delete of something already gone: the ref is
    // already in the state the caller asked for, so there is nothing to write.
    if (entries.length === 0) {
      if (parent !== null) return parent;
      throw new Error("nothing to commit");
    }

    const base = baseTree === null ? undefined : baseTree.sha;
    const tree = await this.gh.send<{ sha: string }>("POST", `${this.base}/git/trees`, {
      tree: entries,
      ...(base === undefined ? {} : { base_tree: base }),
    });

    const commit = await this.gh.send<{ sha: string }>("POST", `${this.base}/git/commits`, {
      message,
      tree: tree.sha,
      parents: parent === null ? [] : [parent],
    });

    if (parent === null) {
      try {
        await this.gh.send("POST", `${this.base}/git/refs`, {
          ref: this.ref,
          sha: commit.sha,
        });
      } catch (err) {
        // Someone else created the ref first: the same race, one step earlier.
        if ((await this.fetchHead()) !== null) throw new RefMoved(this.ref);
        throw err;
      }
      if (this.pinned !== undefined) this.pinned = commit.sha;
      return commit.sha;
    }

    try {
      await this.gh.send("PATCH", `${this.base}/git/refs/${this.shortRef}`, {
        sha: commit.sha,
        force: false,
      });
    } catch (err) {
      // Without force, GitHub rejects an update whose parent is no longer the
      // head. That is the concurrent-write case, not a failure of this write.
      const current = await this.fetchHead();
      if (current !== parent) throw new RefMoved(this.ref);
      throw err;
    }
    if (this.pinned !== undefined) this.pinned = commit.sha;
    return commit.sha;
  }

  /**
   * Write files, re-reading and reapplying once if another writer intervened.
   *
   * Every write is checked after it lands, and made again from a fresh read
   * if it was dropped: GitHub lets a non-fast-forward update through now and
   * then, and an audit verdict, a step record or a report lost that way is
   * simply gone. By default the check is made when the command ends
   * (`checkWrites`), so nothing waits on it; `verify: true` makes it before
   * this returns, for what the next line acts on (a request recorded, the
   * ledger). Live progress, which the next write replaces, is not checked.
   */
  async commitWithRetry(
    build: () => Promise<readonly Change[]>,
    message: string,
    attempts = 4,
    opts: { readonly verify?: boolean } = {},
  ): Promise<string> {
    let lastError: unknown;
    for (let i = 0; i < attempts; i++) {
      try {
        let paths: readonly string[] = [];
        const sha = await this.commit(
          await build().then((c) => {
            paths = c.map((x) => x.path);
            return c;
          }),
          message,
        );
        const passing = paths.length > 0 && paths.every((p) => p.startsWith("live/"));
        if (opts.verify !== false && !(opts.verify === undefined && passing) && this.verifyDelaysMs.length > 0) {
          if (later || opts.verify === undefined) {
            unchecked.push({ store: this, sha, at: Date.now(), paths, redo: () => this.commitWithRetry(build, message, attempts, opts) });
          } else if (await this.lost(sha)) {
            process.stderr.write(`the write "${message}" was dropped from ${this.ref}; making it again\n`);
            throw new RefMoved(this.ref);
          }
        }
        return sha;
      } catch (err) {
        if (!(err instanceof RefMoved)) throw err;
        lastError = err;
        if (this.pinned !== undefined) this.pinned = await this.fetchHead();
        // Back off a little: concurrent writers are rollup, intake and the
        // end-of-run step, and they finish in well under a second.
        await new Promise((r) => setTimeout(r, 150 * (i + 1)));
      }
    }
    throw lastError;
  }

  /**
   * Read one JSON file, compute its next value, and write it on the very
   * commit it was read from, retrying from a fresh read if the ref moved.
   * The budget depends on this: two runs reading the same remaining dollar
   * must not both be told yes.
   */
  async updateJson<T, R>(
    path: string,
    step: (current: T | null) => { readonly next: T | null; readonly result: R },
    message: string,
    attempts = 8,
    opts: { readonly verify?: boolean } = {},
  ): Promise<R> {
    let lastError: unknown;
    for (let i = 0; i < attempts; i++) {
      const head = await this.fetchHead();
      const text = head === null ? null : await this.readAt(head, path);
      const { next, result } = step(text === null ? null : (JSON.parse(text) as T));
      if (next === null) return result;
      try {
        const sha = await this.commit([{ path, content: `${JSON.stringify(next, null, 2)}\n` }], message, head);
        // GitHub let a non-fast-forward update through on trinsports: a
        // settle landed, and a writer that had read the head before it
        // replaced it four seconds later. So the write is checked after it
        // lands, and made again from a fresh read if it was lost. `step` is
        // idempotent for every caller (a key already settled or held is not
        // applied twice), so making it again is safe.
        if (opts.verify !== false && this.verifyDelaysMs.length > 0) {
          if (later) {
            unchecked.push({ store: this, sha, at: Date.now(), paths: [path], redo: () => this.updateJson(path, step, message, attempts, opts) });
          } else if (await this.lost(sha)) {
            throw new RefMoved(this.ref);
          }
        }
        this.lastRead.set(path, `${JSON.stringify(next, null, 2)}\n`);
        return result;
      } catch (err) {
        if (!(err instanceof RefMoved)) throw err;
        lastError = err;
        await new Promise((r) => setTimeout(r, 100 * (i + 1) + Math.floor(Math.random() * 100)));
      }
    }
    throw lastError;
  }

  /**
   * Read several files on one commit, and write what follows from them as one
   * commit on it, retrying from a fresh read if the ref moved. `step` reads
   * through this store, and must be safe to apply again: a dropped write is
   * made again the same way.
   */
  async updateAll<R>(
    step: () => Promise<{ readonly changes: readonly Change[] | null; readonly result: R }>,
    message: string,
    attempts = 8,
  ): Promise<R> {
    let lastError: unknown;
    for (let i = 0; i < attempts; i++) {
      const head = await this.pin();
      try {
        const { changes, result } = await step();
        if (changes === null) return result;
        const sha = await this.commit(changes, message, head);
        if (this.verifyDelaysMs.length > 0) {
          const paths = changes.map((c) => c.path);
          this.unpin();
          if (later) unchecked.push({ store: this, sha, at: Date.now(), paths, redo: () => this.updateAll(step, message, attempts) });
          else if (await this.lost(sha)) throw new RefMoved(this.ref);
        }
        return result;
      } catch (err) {
        if (!(err instanceof RefMoved)) throw err;
        lastError = err;
        await new Promise((r) => setTimeout(r, 100 * (i + 1) + Math.floor(Math.random() * 100)));
      } finally {
        this.unpin();
      }
    }
    throw lastError;
  }

  /** When a write is checked after it lands; none under the test runner unless a test sets them. */
  verifyDelaysMs: readonly number[] = process.env["VITEST"] === undefined ? [5_000, 15_000] : [];

  /**
   * Whether a commit this store wrote at `since` has been dropped from the ref:
   * the head no longer contains it. A head that only looks older than the
   * commit is a stale read, not a loss.
   */
  async lost(sha: string, since: number = Date.now()): Promise<boolean> {
    for (const [i, at] of this.verifyDelaysMs.entries()) {
      // Checks whose time has all passed are one look, not several.
      const next = this.verifyDelaysMs[i + 1];
      if (next !== undefined && since + next <= Date.now()) continue;
      await new Promise((r) => setTimeout(r, Math.max(0, since + at - Date.now())));
      if (await this.gone(sha)) return true;
    }
    return false;
  }

  /** Whether the ref, as it is now, no longer contains this commit. */
  async gone(sha: string): Promise<boolean> {
    const head = await this.fetchHead();
    if (head === null) return true;
    if (head === sha) return false;
    const cmp = await this.gh.get<{ status: string }>(`${this.base}/compare/${sha}...${head}`).catch(() => null);
    return cmp?.status === "diverged";
  }

  /**
   * Replace the ref with a single parentless commit holding exactly the paths
   * given, reusing their existing blobs. This is how the media ref is bounded
   * (doc 07): deleting a file in a child commit leaves its blob reachable from
   * history, so the repository keeps paying for it. A parentless commit drops
   * the history, and with it everything not listed.
   *
   * Force is correct and necessary here: the new commit is deliberately not a
   * descendant of the old head. It is only ever used on the media ref.
   */
  async replaceWith(keep: readonly string[], message: string): Promise<string> {
    const head = await this.fetchHead();
    if (head === null) throw new Error(`${this.ref} does not exist`);
    const tree = await this.treeOf(head);
    const bySha = new Map(tree.tree.filter((e) => e.type === "blob").map((e) => [e.path, e.sha]));

    const entries = keep.map((path) => {
      const sha = bySha.get(path);
      if (sha === undefined || sha === null) throw new Error(`${path} is not on ${this.ref}`);
      return { path, mode: "100644", type: "blob", sha };
    });

    // No base_tree: the new tree is exactly these entries and nothing else.
    const newTree = await this.gh.send<{ sha: string }>("POST", `${this.base}/git/trees`, {
      tree: entries,
    });
    const commit = await this.gh.send<{ sha: string }>("POST", `${this.base}/git/commits`, {
      message,
      tree: newTree.sha,
      parents: [],
    });
    await this.gh.send("PATCH", `${this.base}/git/refs/${this.shortRef}`, {
      sha: commit.sha,
      force: true,
    });
    return commit.sha;
  }

  /** Read and parse a JSON file, or null when it is absent. */
  async readJson<T>(path: string): Promise<T | null> {
    const text = await this.read(path);
    return text === null ? null : (JSON.parse(text) as T);
  }
}
