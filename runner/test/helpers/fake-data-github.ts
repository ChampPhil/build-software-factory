import { createHash } from "node:crypto";
import type { GitHub } from "../../src/lib/github.js";

/**
 * A GitHub that answers only the Git Data API's documented paths and rejects
 * anything else, so a test of the data ref cannot pass against a path the real
 * API does not have.
 */
export function fakeDataGitHub(repo = "o/r") {
  const base = `repos/${repo}`;
  const blobs = new Map<string, string>();
  const trees = new Map<string, { path: string; sha: string }[]>();
  const commits = new Map<string, { tree: string; parents: string[] }>();
  const refs = new Map<string, string>();
  const calls: string[] = [];
  const sha = (x: unknown) => createHash("sha1").update(JSON.stringify(x) + Math.random()).digest("hex");
  const ZERO = "0".repeat(40);
  /** Whether `commit` has `ancestor` in its history. */
  const descends = (commit: string, ancestor: string): boolean => {
    const seen = new Set<string>();
    const todo = [commit];
    while (todo.length > 0) {
      const c = todo.pop()!;
      if (c === ancestor) return true;
      if (seen.has(c)) continue;
      seen.add(c);
      todo.push(...(commits.get(c)?.parents ?? []));
    }
    return false;
  };

  const get = async <T>(path: string): Promise<T> => {
    calls.push(`GET ${path}`);
    let m: RegExpExecArray | null;
    if ((m = new RegExp(`^${base}/git/ref/(.+)$`).exec(path))) {
      const s = refs.get(`refs/${m[1]}`);
      if (s === undefined) throw new Error("Not Found (HTTP 404)");
      return { object: { sha: s } } as T;
    }
    if ((m = new RegExp(`^${base}/git/commits/([0-9a-f]+)$`).exec(path))) {
      const c = commits.get(m[1] ?? "");
      if (c === undefined) throw new Error("Not Found (HTTP 404)");
      return { tree: { sha: c.tree }, parents: c.parents.map((p) => ({ sha: p })) } as T;
    }
    if ((m = new RegExp(`^${base}/git/trees/([0-9a-f]+)\\?recursive=1$`).exec(path))) {
      // GitHub's response carries the tree's own sha, which the store uses as
      // the base of the next tree.
      return { sha: m[1], tree: (trees.get(m[1] ?? "") ?? []).map((e) => ({ ...e, type: "blob", mode: "100644" })) } as T;
    }
    if ((m = new RegExp(`^${base}/git/blobs/([0-9a-f]+)$`).exec(path))) {
      return { content: Buffer.from(blobs.get(m[1] ?? "") ?? "").toString("base64"), encoding: "base64" } as T;
    }
    throw new Error(`not a GitHub endpoint: GET ${path}`);
  };

  const send = async <T>(method: string, path: string, body: Record<string, unknown>): Promise<T> => {
    calls.push(`${method} ${path}`);
    if (method === "POST" && path === `${base}/git/blobs`) {
      const s = sha(body);
      blobs.set(s, Buffer.from(String(body["content"]), "base64").toString("utf8"));
      return { sha: s } as T;
    }
    if (method === "POST" && path === `${base}/git/trees`) {
      const baseTree = typeof body["base_tree"] === "string" ? trees.get(body["base_tree"]) ?? [] : [];
      const entries = new Map(baseTree.map((e) => [e.path, e]));
      for (const e of body["tree"] as { path: string; sha: string | null }[]) {
        // GitHub refuses to delete a path its base tree does not hold. That
        // refusal crashed `bsf run decide` after a verifier verdict.
        if (e.sha === null && !entries.has(e.path)) throw new Error("gh: GitRPC::BadObjectState (HTTP 422)");
        if (e.sha === null) entries.delete(e.path);
        else entries.set(e.path, { path: e.path, sha: e.sha });
      }
      const s = sha(body);
      trees.set(s, [...entries.values()]);
      return { sha: s } as T;
    }
    if (method === "POST" && path === `${base}/git/commits`) {
      const s = sha(body);
      commits.set(s, { tree: String(body["tree"]), parents: body["parents"] as string[] });
      return { sha: s } as T;
    }
    if (method === "POST" && path === "graphql") {
      const query = String(body["query"]);
      const vars = body["variables"] as Record<string, unknown>;
      if (/repository\(owner: \$owner, name: \$name\) \{ id \}/.test(query)) {
        return { data: { repository: { id: `R_${String(vars["owner"])}_${String(vars["name"])}` } } } as T;
      }
      if (query.includes("updateRefs(")) {
        if (vars["repo"] !== `R_${repo.replace("/", "_")}`) throw new Error("gh: Could not resolve to a node (HTTP 200)");
        // As GitHub: every update is checked first, then all land or none do.
        const updates = vars["updates"] as { name: string; afterOid: string; beforeOid?: string; force?: boolean }[];
        for (const u of updates) {
          if (!/^refs\/.+\/.+/.test(u.name)) throw new Error("ref must be fully qualified");
          const now = refs.get(u.name) ?? ZERO;
          // A stale beforeOid comes back as GitHub's untyped error, word for word.
          if (u.beforeOid !== undefined && u.beforeOid !== now) throw new Error("gh: Something went wrong while executing your query. Please include `0000:0000` when reporting this issue.");
          if (u.force !== true && now !== ZERO && u.afterOid !== ZERO && !descends(u.afterOid, now)) throw new Error("gh: rejecting non-fast forward update");
        }
        for (const u of updates) {
          if (u.afterOid === ZERO) refs.delete(u.name);
          else refs.set(u.name, u.afterOid);
        }
        return { data: { updateRefs: { clientMutationId: null } } } as T;
      }
    }
    throw new Error(`not a GitHub endpoint: ${method} ${path}`);
  };

  return { gh: { repo, get, send } as unknown as GitHub, calls, refs };
}
