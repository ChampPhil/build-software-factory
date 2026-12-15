import type { GitHub } from "./github.js";
import type { GitData } from "./gitdata.js";

export interface Loader {
  read(path: string): Promise<string | null>;
}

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
 * One commit per write, with the parent read at the start of the write. The
 * ref is then moved with GraphQL's `updateRefs`, whose `beforeOid` is that
 * parent: GitHub moves the ref only if it still points there, so a write that
 * another writer overtook is refused, never silently overwritten, and the
 * caller retries on the new head. The REST ref update has no such field, and
 * on one repo it let an overtaken write replace a newer one (commit 976b3f6);
 * the 15-second check that patched that is gone with the cause.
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

/** All zeros: as `beforeOid`, "the ref must not exist yet"; as `afterOid`, "delete it". */
export const NO_COMMIT = "0".repeat(40);

/** Each client's repository GraphQL node id, read once per client. */
const repoIds = new WeakMap<GitHub, Promise<string>>();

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
  /** Blobs this store has made, by their base64 content. */
  private readonly madeBlobs = new Map<string, string>();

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

  /**
   * One file's bytes, base64, as of a commit on this ref (an image, a clip).
   * `readAt` returns text, which would spoil a binary file. Null when the
   * commit has no such file. Always over the API: media is not fetched over git.
   */
  async readBase64At(commit: string, path: string): Promise<string | null> {
    const tree = await this.treeOf(commit);
    const entry = tree.tree.find((e) => e.path === path && e.type === "blob");
    if (entry?.sha === undefined || entry.sha === null) return null;
    const blob = await this.gh.get<BlobResponse>(`${this.base}/git/blobs/${entry.sha}`);
    return blob.encoding === "base64" ? blob.content.replace(/\s+/g, "") : Buffer.from(blob.content, "utf8").toString("base64");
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
      // Binary content arrives base64 already. Encoding it again stored
      // every screenshot as base64 text, which no browser can show.
      const content = c.encoding === "base64" ? c.content : Buffer.from(c.content, "utf8").toString("base64");
      // A blob does not depend on the parent, so a retried write reuses it:
      // each retry is then only a few quick calls, and a busy ref, where
      // another run writes every few seconds, stops winning every race.
      let sha = this.madeBlobs.get(content);
      if (sha === undefined) {
        sha = (await this.gh.send<{ sha: string }>("POST", `${this.base}/git/blobs`, { content, encoding: "base64" })).sha;
        if (this.madeBlobs.size > 200) this.madeBlobs.clear();
        this.madeBlobs.set(content, sha);
      }
      entries.push({ path: c.path, mode: "100644", type: "blob", sha });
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

    await this.moveRef(parent, commit.sha);
    if (this.pinned !== undefined) this.pinned = commit.sha;
    return commit.sha;
  }

  /**
   * Point the ref at `to`, but only if it still points at `from` (null: only
   * if it does not exist yet). GitHub checks that and moves the ref in one
   * step (`updateRefs`, `beforeOid`), so a writer that was overtaken is
   * refused instead of replacing the newer write.
   *
   * GitHub answers a stale `beforeOid` with a generic error that has no type
   * ("Something went wrong while executing your query"), so the error's words
   * decide nothing: after any failure the ref is read again. If it no longer
   * points at `from`, another writer got there first and the caller retries on
   * the new head (RefMoved). Otherwise the failure is real and is thrown.
   */
  private async moveRef(from: string | null, to: string, force = false): Promise<void> {
    const update = { name: this.ref, afterOid: to, beforeOid: from ?? NO_COMMIT, ...(force ? { force: true } : {}) };
    try {
      const r = await this.gh.send<{ data?: unknown; errors?: readonly { message?: string }[] }>("POST", "graphql", {
        query: "mutation($repo: ID!, $updates: [RefUpdate!]!) { updateRefs(input: { repositoryId: $repo, refUpdates: $updates }) { clientMutationId } }",
        variables: { repo: await this.repoId(), updates: [update] },
      });
      if (r.errors !== undefined && r.errors.length > 0) throw new Error(r.errors.map((e) => e.message ?? "").join("; "));
    } catch (err) {
      const current = await this.fetchHead();
      if (current !== from) throw new RefMoved(this.ref);
      throw err;
    }
  }

  /** This repository's GraphQL node id, which `updateRefs` needs. */
  private repoId(): Promise<string> {
    let id = repoIds.get(this.gh);
    if (id === undefined) {
      const [owner, name] = this.gh.repo.split("/");
      id = this.gh
        .send<{ data?: { repository?: { id?: string } } }>("POST", "graphql", {
          query: "query($owner: String!, $name: String!) { repository(owner: $owner, name: $name) { id } }",
          variables: { owner, name },
        })
        .then((r) => {
          const got = r.data?.repository?.id;
          if (typeof got !== "string") throw new Error(`could not read the repository id of ${this.gh.repo}`);
          return got;
        });
      id.catch(() => repoIds.delete(this.gh));
      repoIds.set(this.gh, id);
    }
    return id;
  }

  /**
   * Write files, re-reading and reapplying if another writer got there first.
   * A write that returns has landed: the ref moved only if it still pointed
   * at the commit the write was built on.
   */
  async commitWithRetry(build: () => Promise<readonly Change[]>, message: string, attempts = 10): Promise<string> {
    let lastError: unknown;
    for (let i = 0; i < attempts; i++) {
      try {
        // The parent is read here and passed in, so the ref only moves if
        // nobody wrote between this read and the update. A pinned store
        // reads from that same commit: a change built from an older pin and
        // written on a newer parent would drop what landed in between.
        const parent = await this.fetchHead();
        if (this.pinned !== undefined) this.pinned = parent;
        return await this.commit(await build(), message, parent);
      } catch (err) {
        if (!(err instanceof RefMoved)) throw err;
        lastError = err;
        // Many runs can start at once (a person closing a batch of issues),
        // so the wait grows, with jitter, until the writers spread out.
        await new Promise((r) => setTimeout(r, Math.min(4000, 150 * 2 ** i) + Math.floor(Math.random() * 250)));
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
  ): Promise<R> {
    let lastError: unknown;
    for (let i = 0; i < attempts; i++) {
      const head = await this.fetchHead();
      const text = head === null ? null : await this.readAt(head, path);
      const { next, result } = step(text === null ? null : (JSON.parse(text) as T));
      if (next === null) return result;
      try {
        await this.commit([{ path, content: `${JSON.stringify(next, null, 2)}\n` }], message, head);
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
   * through this store, and must be safe to apply again.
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
        await this.commit(changes, message, head);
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

  /**
   * Replace the ref with a single parentless commit holding exactly the paths
   * given, reusing their existing blobs. This is how the media ref is bounded
   * (doc 07): deleting a file in a child commit leaves its blob reachable from
   * history, so the repository keeps paying for it. A parentless commit drops
   * the history, and with it everything not listed.
   *
   * Force is correct and necessary here: the new commit is deliberately not a
   * descendant of the old head. It is only ever used on the media ref. If the
   * ref moved meanwhile, this throws RefMoved and the caller can run it again.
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
    // Forced, but still only over the head this was built from: a recording
    // stored while the history was being cut is not thrown away with it.
    await this.moveRef(head, commit.sha, true);
    return commit.sha;
  }

  /** Read and parse a JSON file, or null when it is absent. */
  async readJson<T>(path: string): Promise<T | null> {
    const text = await this.read(path);
    return text === null ? null : (JSON.parse(text) as T);
  }
}
