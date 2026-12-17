import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import YAML from "yaml";
import type { ChatDoc, FactoryConfig, GuardrailList, InboxEnvelope, PolicyConfig, SandboxRecipe, WorkItemDoc } from "@bsf/shared";
import { GitHub, GitHubError } from "../src/lib/github.js";
import { DataRefStore } from "../src/lib/dataref.js";
import { FactoryStore } from "../src/state/store.js";
import { runChiefOfStaff } from "../src/chat/chief-of-staff.js";
import { readIssueEvent } from "../src/chat/issue-event.js";
import { runWorkSupervisor } from "../src/work/work-loop.js";
import { runAgentSession } from "../src/isolate/agent-runner.js";
import { runProseGuardrails } from "../src/guardrails/engine.js";
import { handlePrReviewRevision } from "../src/commands/check-pr.js";
import { dispatchOrQueue, SLOT_WAIT_NOTE } from "../src/work/dispatch.js";
import { installLocalHook, uploadCorrection } from "../src/local/memex-sync.js";
import { reapStaleLiveRefs } from "../src/live/live-publisher.js";
import { ulid } from "../src/lib/ids.js";
import { resumePausedItems } from "../src/work/resume.js";
import { MAX_PAUSE_HITS } from "../src/work/pause.js";

/* -------------------------------------------------------------------------- */
/* Real in-process HTTP GitHub REST API Server                                */
/* -------------------------------------------------------------------------- */

interface MockPull {
  number: number;
  title: string;
  body: string;
  head: { ref: string };
  base: { ref: string };
  draft: boolean;
  state: string;
  merged: boolean;
  /** What GitHub would report as the size of the change, when a test wants it to differ from the branch. */
  changed_files?: number;
  additions?: number;
  deletions?: number;
}

class MockGitHubServer {
  private server: Server | null = null;
  url = "";
  readonly blobs = new Map<string, { content: string; encoding: string }>();
  readonly trees = new Map<string, Array<{ path: string; mode: string; type: string; sha: string }>>();
  readonly commits = new Map<string, { tree: { sha: string }; parents: Array<{ sha: string }>; message: string }>();
  readonly refs = new Map<string, string>();
  readonly pulls = new Map<number, MockPull>();
  readonly issueComments: Array<{ issue: number; body: string }> = [];
  readonly checkRuns: Array<{ id: number; name: string; head_sha: string; status: string; conclusion?: string; output?: Record<string, unknown> }> = [];
  readonly dispatches: Array<{ workflow: string; ref: string; inputs: Record<string, unknown> }> = [];
  private nextPr = 1;
  private nextCheck = 100;

  async start(): Promise<void> {
    this.server = createServer((req, res) => {
      void this.handle(req, res);
    });
    await new Promise<void>((res) => this.server!.listen(0, "127.0.0.1", res));
    const addr = this.server.address();
    if (!addr || typeof addr === "string") throw new Error("Failed to bind MockGitHubServer");
    this.url = `http://127.0.0.1:${addr.port}`;
  }

  async stop(): Promise<void> {
    if (!this.server) return;
    await new Promise<void>((res) => this.server!.close(() => res()));
    this.server = null;
  }

  private sha(seed: string): string {
    return createHash("sha1").update(seed).digest("hex");
  }

  private async readBody(req: IncomingMessage): Promise<string> {
    const chunks: Buffer[] = [];
    for await (const c of req) chunks.push(Buffer.isBuffer(c) ? c : Buffer.from(c));
    return Buffer.concat(chunks).toString("utf8");
  }

  private sendJson(res: ServerResponse, status: number, body: unknown): void {
    res.writeHead(status, { "content-type": "application/json" });
    res.end(body === undefined ? "" : JSON.stringify(body));
  }

  private async handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const method = (req.method ?? "GET").toUpperCase();
    const fullUrl = new URL(req.url ?? "/", this.url);
    const path = fullUrl.pathname.replace(/^\/repos\/[^/]+\/[^/]+\//, "");
    const rawBody = method === "GET" || method === "DELETE" ? "" : await this.readBody(req);
    const body = rawBody ? (JSON.parse(rawBody) as Record<string, unknown>) : {};

    // GraphQL: the data store reads blobs in batches and moves refs only if nobody else did.
    if (method === "POST" && path === "/graphql") {
      const query = body["query"] as string;
      const vars = (body["variables"] ?? {}) as { updates?: Array<{ name: string; afterOid: string; beforeOid?: string; force?: boolean }> };
      if (query.includes("updateRefs")) {
        const none = "0".repeat(40);
        for (const u of vars.updates ?? []) {
          if (!u.force && u.beforeOid !== undefined && u.beforeOid !== (this.refs.get(u.name) ?? none)) {
            return this.sendJson(res, 200, { errors: [{ message: "ref moved" }] });
          }
          if (u.afterOid === none) this.refs.delete(u.name);
          else this.refs.set(u.name, u.afterOid);
        }
        return this.sendJson(res, 200, { data: {} });
      }
      const repository: Record<string, unknown> = { id: "R_e2e" };
      for (const [, key, oid] of query.matchAll(/(b\d+):object\(oid:"([0-9a-f]+)"\)/g)) {
        const blob = this.blobs.get(oid!);
        if (blob) repository[key!] = { text: Buffer.from(blob.content, "base64").toString("utf8"), isTruncated: false, isBinary: false };
      }
      return this.sendJson(res, 200, { data: { repository } });
    }

    // Git Blobs
    if (method === "POST" && path === "git/blobs") {
      const content = ((body["content"] as string | undefined) ?? "");
      const encoding = ((body["encoding"] as string | undefined) ?? "utf-8");
      const b64 = encoding === "base64" ? content : Buffer.from(content, "utf8").toString("base64");
      const sha = this.sha(`blob:${b64}:${this.blobs.size}`);
      this.blobs.set(sha, { content: b64, encoding: "base64" });
      return this.sendJson(res, 201, { sha });
    }
    if (method === "GET" && path.startsWith("git/blobs/")) {
      const sha = path.slice("git/blobs/".length);
      const b = this.blobs.get(sha);
      if (!b) return this.sendJson(res, 404, { message: "Not Found" });
      return this.sendJson(res, 200, { sha, content: b.content, encoding: "base64" });
    }

    // Git Trees
    if (method === "POST" && path === "git/trees") {
      const baseTreeSha = typeof body["base_tree"] === "string" ? body["base_tree"] : undefined;
      const baseEntries = baseTreeSha ? [...(this.trees.get(baseTreeSha) ?? [])] : [];
      const byPath = new Map(baseEntries.map((e) => [e.path, e]));
      const incoming = (body["tree"] as Array<{ path: string; mode?: string; type?: string; sha?: string | null; content?: string }>) ?? [];
      for (const item of incoming) {
        if (item.sha === null) {
          byPath.delete(item.path);
          continue;
        }
        let sha = item.sha ?? "";
        if (!sha && typeof item.content === "string") {
          const b64 = Buffer.from(item.content, "utf8").toString("base64");
          sha = this.sha(`inline-blob:${item.path}:${b64}:${this.blobs.size}`);
          this.blobs.set(sha, { content: b64, encoding: "base64" });
        }
        byPath.set(item.path, { path: item.path, mode: item.mode ?? "100644", type: item.type ?? "blob", sha });
      }
      const entries = [...byPath.values()];
      const sha = this.sha(`tree:${JSON.stringify(entries)}:${this.trees.size}`);
      this.trees.set(sha, entries);
      return this.sendJson(res, 201, { sha, tree: entries });
    }
    if (method === "GET" && path.startsWith("git/trees/")) {
      const sha = path.slice("git/trees/".length);
      const tree = this.trees.get(sha);
      if (!tree) return this.sendJson(res, 404, { message: "Not Found" });
      return this.sendJson(res, 200, { sha, tree, truncated: false });
    }

    // Git Commits
    if (method === "POST" && path === "git/commits") {
      const treeSha = ((body["tree"] as string | undefined) ?? "");
      const parents = ((body["parents"] as string[]) ?? []).map((sha) => ({ sha }));
      const message = ((body["message"] as string | undefined) ?? "");
      const sha = this.sha(`commit:${treeSha}:${JSON.stringify(parents)}:${message}:${this.commits.size}`);
      this.commits.set(sha, { tree: { sha: treeSha }, parents, message });
      return this.sendJson(res, 201, { sha, tree: { sha: treeSha }, parents, message });
    }
    if (method === "GET" && path.startsWith("git/commits/")) {
      const sha = path.slice("git/commits/".length);
      const c = this.commits.get(sha);
      if (!c) return this.sendJson(res, 404, { message: "Not Found" });
      return this.sendJson(res, 200, { sha, ...c });
    }

    // Git Refs
    if (method === "GET" && path.startsWith("git/ref/")) {
      const shortRef = path.slice("git/ref/".length);
      const fullRef = `refs/${shortRef}`;
      const sha = this.refs.get(fullRef);
      if (!sha) return this.sendJson(res, 404, { message: "Not Found" });
      return this.sendJson(res, 200, { ref: fullRef, object: { sha, type: "commit" } });
    }
    if (method === "GET" && path.startsWith("git/matching-refs/")) {
      const prefix = `refs/${path.slice("git/matching-refs/".length)}`;
      const matched = [...this.refs.entries()]
        .filter(([r]) => r.startsWith(prefix))
        .map(([r, sha]) => ({ ref: r, object: { sha, type: "commit" } }));
      return this.sendJson(res, 200, matched);
    }
    if (method === "POST" && path === "git/refs") {
      const fullRef = ((body["ref"] as string | undefined) ?? "");
      const sha = ((body["sha"] as string | undefined) ?? "");
      this.refs.set(fullRef, sha);
      return this.sendJson(res, 201, { ref: fullRef, object: { sha, type: "commit" } });
    }
    if (method === "PATCH" && path.startsWith("git/refs/")) {
      const shortRef = path.slice("git/refs/".length);
      const fullRef = `refs/${shortRef}`;
      if (!this.refs.has(fullRef)) return this.sendJson(res, 404, { message: "Not Found" });
      const sha = ((body["sha"] as string | undefined) ?? "");
      this.refs.set(fullRef, sha);
      return this.sendJson(res, 200, { ref: fullRef, object: { sha, type: "commit" } });
    }
    if (method === "DELETE" && path.startsWith("git/refs/")) {
      const shortRef = path.slice("git/refs/".length);
      const fullRef = `refs/${shortRef}`;
      this.refs.delete(fullRef);
      return this.sendJson(res, 204, undefined);
    }

    // Repository
    if (method === "GET" && /^\/repos\/[^/]+\/[^/]+$/.test(path)) return this.sendJson(res, 200, { default_branch: "main" });

    // Pull Requests
    if (method === "POST" && path === "pulls") {
      const num = this.nextPr++;
      const pr: MockPull = {
        number: num,
        title: ((body["title"] as string | undefined) ?? ""),
        body: ((body["body"] as string | undefined) ?? ""),
        head: { ref: ((body["head"] as string | undefined) ?? "") },
        base: { ref: ((body["base"] as string | undefined) ?? "main") },
        draft: Boolean(body["draft"]),
        state: "open",
        merged: false,
      };
      this.pulls.set(num, pr);
      return this.sendJson(res, 201, pr);
    }
    if (method === "PATCH" && /^pulls\/\d+$/.test(path)) {
      const num = Number(path.split("/")[1]);
      const pr = this.pulls.get(num);
      if (!pr) return this.sendJson(res, 404, { message: "Not Found" });
      if (typeof body["title"] === "string") pr.title = body["title"];
      if (typeof body["body"] === "string") pr.body = body["body"];
      if (typeof body["base"] === "string") pr.base = { ref: body["base"] };
      return this.sendJson(res, 200, pr);
    }
    if (method === "GET" && /^\/repos\/[^/]+\/[^/]+$/.test(path)) return this.sendJson(res, 200, { default_branch: "main" });
    if (method === "GET" && path === "pulls") {
      const state = fullUrl.searchParams.get("state") ?? "open";
      const base = fullUrl.searchParams.get("base");
      const list = [...this.pulls.values()].filter((p) => (state === "all" || p.state === state) && (!base || p.base.ref === base));
      return this.sendJson(res, 200, list);
    }
    if (method === "GET" && /^pulls\/\d+$/.test(path)) {
      const num = Number(path.split("/")[1]);
      const pr = this.pulls.get(num);
      if (!pr) return this.sendJson(res, 404, { message: "Not Found" });
      return this.sendJson(res, 200, pr);
    }

    if (method === "PUT" && /^pulls\/\d+\/merge$/.test(path)) {
      const pr = this.pulls.get(Number(path.split("/")[1]));
      if (!pr) return this.sendJson(res, 404, { message: "Not Found" });
      pr.merged = true;
      pr.state = "closed";
      return this.sendJson(res, 200, { merged: true });
    }

    // Issue Comments
    if (method === "POST" && /^issues\/\d+\/comments$/.test(path)) {
      const issue = Number(path.split("/")[1]);
      this.issueComments.push({ issue, body: ((body["body"] as string | undefined) ?? "") });
      return this.sendJson(res, 201, { id: this.issueComments.length });
    }

    // Check Runs
    if (method === "POST" && path === "check-runs") {
      const id = this.nextCheck++;
      this.checkRuns.push({
        id,
        name: ((body["name"] as string | undefined) ?? ""),
        head_sha: ((body["head_sha"] as string | undefined) ?? ""),
        status: ((body["status"] as string | undefined) ?? "in_progress"),
        ...(typeof body["conclusion"] === "string" ? { conclusion: body["conclusion"] } : {}),
        ...(body["output"] ? { output: body["output"] as Record<string, unknown> } : {}),
      });
      return this.sendJson(res, 201, { id });
    }
    if (method === "PATCH" && /^check-runs\/\d+$/.test(path)) {
      const id = Number(path.split("/")[1]);
      const cr = this.checkRuns.find((c) => c.id === id);
      if (!cr) return this.sendJson(res, 404, { message: "Not Found" });
      if (typeof body["status"] === "string") cr.status = body["status"];
      if (typeof body["conclusion"] === "string") cr.conclusion = body["conclusion"];
      if (body["output"]) cr.output = body["output"] as Record<string, unknown>;
      return this.sendJson(res, 200, cr);
    }

    // Workflow Dispatches
    if (method === "POST" && /^actions\/workflows\/[^/]+\/dispatches$/.test(path)) {
      const workflow = path.split("/")[2]!;
      this.dispatches.push({
        workflow,
        ref: ((body["ref"] as string | undefined) ?? "main"),
        inputs: (body["inputs"] as Record<string, unknown>) ?? {},
      });
      return this.sendJson(res, 204, undefined);
    }

    return this.sendJson(res, 404, { message: `Unhandled mock route: ${method} ${path}` });
  }
}

class LocalHttpGitHub extends GitHub {
  constructor(private readonly baseUrl: string, repo = "owner/e2e-repo") {
    super({ repo, token: "ghs_mock_token" });
  }

  override async accessToken(): Promise<string> {
    // Return empty so git push uses our local bare origin without GitHub HTTPS extraheader
    return "";
  }

  override async get<T>(path: string): Promise<T> {
    const res = await fetch(`${this.baseUrl}/${path.replace(/^\//, "")}`);
    const text = await res.text();
    if (!res.ok) throw new GitHubError(path, `HTTP ${res.status}: ${text}`);
    return (text ? JSON.parse(text) : undefined) as T;
  }

  override async send<T>(method: "POST" | "PATCH" | "PUT" | "DELETE", path: string, body?: unknown): Promise<T> {
    const res = await fetch(`${this.baseUrl}/${path.replace(/^\//, "")}`, {
      method,
      headers: body !== undefined ? { "content-type": "application/json" } : {},
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    });
    const text = await res.text();
    if (!res.ok) throw new GitHubError(path, `HTTP ${res.status}: ${text}`);
    return (text ? JSON.parse(text) : undefined) as T;
  }
}

/* -------------------------------------------------------------------------- */
/* Real Stub Claude CLI (spawned as an actual OS child process)               */
/* -------------------------------------------------------------------------- */

const STUB_CLAUDE_SCRIPT = `
import { readFileSync, writeFileSync, mkdirSync, existsSync } from "node:fs";
import { join } from "node:path";

const chunks = [];
for await (const c of process.stdin) chunks.push(c);
const prompt = Buffer.concat(chunks).toString("utf8");
const outDir = process.env.BSF_OUT_DIR || process.cwd();
const modeFile = process.env.BSF_E2E_MODE_FILE;
const stateFile = process.env.BSF_E2E_STATE_FILE;
const cfg = modeFile && existsSync(modeFile) ? JSON.parse(readFileSync(modeFile, "utf8")) : { mode: "happy" };
const state = stateFile && existsSync(stateFile) ? JSON.parse(readFileSync(stateFile, "utf8")) : { calls: 0 };
state.calls += 1;
state.lastPromptBytes = Buffer.byteLength(prompt, "utf8");
state.lastPromptExcerpt = prompt.slice(0, 600);
if (prompt.includes("Your earlier work stopped because a usage limit was reached")) state.sawLimitNote = true;
if (stateFile) writeFileSync(stateFile, JSON.stringify(state), "utf8");

mkdirSync(join(outDir, "media"), { recursive: true });
const emit = (obj) => process.stdout.write(JSON.stringify(obj) + "\\n");

// Prose one-shot call
if (prompt.includes("Check changed files against repository prose rules")) {
  if (cfg.mode === "braced-prose") {
    emit({ type: "result", session_id: "sess_prose", result: "Notes {not json} here. {\\"violations\\": []} Done {ok}." });
    process.exit(0);
  }
  if (cfg.mode === "malformed-prose") {
    emit({ type: "result", session_id: "sess_prose", result: "Looks good! Note: config {foo: bar} has no issues {at all}." });
    process.exit(0);
  }
  emit({ type: "result", session_id: "sess_prose", result: JSON.stringify({ violations: [] }) });
  process.exit(0);
}

// PR presenter call
if (prompt.includes("<run_meta")) {
  emit({ type: "result", session_id: "sess_pres", result: JSON.stringify({ title: cfg.prTitle || "Add feature cleanly", markdown: "## Summary\\nImplemented and verified end-to-end." }) });
  process.exit(0);
}

// Verifier call
if (prompt.includes("# Spec to Verify")) {
  writeFileSync(join(outDir, "result.json"), JSON.stringify({ verdict: "pass", breakdown: "Independently verified built artifact." }), "utf8");
  writeFileSync(join(outDir, "media", "proof.txt"), "All assertions passed.\\n", "utf8");
  emit({ type: "result", session_id: "sess_v1", result: JSON.stringify({ verdict: "pass", breakdown: "Independently verified built artifact." }) });
  process.exit(0);
}

// Chief of Staff call
if (prompt.includes("## Current Factory State Summary")) {
  if (cfg.mode === "chief-propose") {
    const reply = {
      action: "propose_spec",
      reply: "Here is a concise plan to add the greeting helper.",
      title: "Add greeting helper",
      pipeline: "product_work",
      spec_markdown: "Export greet(name) from src/app.js returning Hello, <name>!",
    };
    emit({ type: "result", session_id: "sess_c1", result: "\`\`\`json\\n" + JSON.stringify(reply) + "\\n\`\`\`" });
    process.exit(0);
  }
  if (cfg.mode === "chief-crash") {
    process.stderr.write("Simulated fatal harness crash\\n");
    process.exit(2);
  }
  if (cfg.mode === "chief-issue-reply") {
    emit({ type: "result", session_id: "sess_c2", result: "Thanks for filing this issue! I reviewed the repo and can help scope it." });
    process.exit(0);
  }
  emit({ type: "result", session_id: "sess_c0", result: "Acknowledged." });
  process.exit(0);
}

// Builder calls
if (cfg.mode === "stress-250kb") {
  emit({ type: "result", session_id: "sess_big", result: "RECEIVED_BYTES=" + Buffer.byteLength(prompt, "utf8") });
  process.exit(0);
}

if (cfg.mode === "sigterm-mid-run") {
  emit({ type: "assistant", session_id: "sess_sig", message: { content: [{ type: "text", text: "Starting long build..." }] } });
  setTimeout(() => process.exit(0), 30000);
  // Signal parent test that builder is running
  if (cfg.readyFlag) writeFileSync(cfg.readyFlag, "running", "utf8");
  await new Promise(() => {});
}

if (cfg.mode === "fail-static-then-fix") {
  const attempt = state.builderAttempt = (state.builderAttempt || 0) + 1;
  if (stateFile) writeFileSync(stateFile, JSON.stringify(state), "utf8");
  if (attempt === 1) {
    // Deliberately break static guardrail (no-todo)
    writeFileSync(join(process.cwd(), "src", "app.js"), "export function greet(n) { // FORBIDDEN_TOKEN\\n  return 'Hello, ' + n + '!'; }\\n", "utf8");
  } else {
    // Verify feedback from attempt 1 was delivered
    const gotFeedback = prompt.includes("no-forbidden-token") || prompt.includes("FORBIDDEN_TOKEN");
    writeFileSync(join(process.cwd(), "src", "app.js"), "export function greet(n) { return 'Hello, ' + n + '!'; } // feedback=" + gotFeedback + "\\n", "utf8");
  }
  writeFileSync(join(outDir, "result.json"), JSON.stringify({ complete: true, report: "Attempt " + attempt + " done." }), "utf8");
  emit({ type: "result", session_id: "sess_b_retry", result: JSON.stringify({ complete: true, report: "Attempt " + attempt + " done." }) });
  process.exit(0);
}

if (cfg.mode === "usage-limit" || cfg.mode === "usage-limit-then-finish") {
  // A tool that stops on its usage limit: it reports the limit the way the real stream does, then exits with an error.
  const first = (state.limitCalls = (state.limitCalls || 0) + 1) === 1;
  if (stateFile) writeFileSync(stateFile, JSON.stringify(state), "utf8");
  if (cfg.mode === "usage-limit-then-finish" && !first) {
    writeFileSync(join(process.cwd(), "src", "app.js"), "export function greet(n) { return 'Hello, ' + n + '!'; }\\n", "utf8");
    writeFileSync(join(outDir, "result.json"), JSON.stringify({ complete: true, report: "Finished after the limit reset." }), "utf8");
    emit({ type: "result", session_id: "sess_limit", result: JSON.stringify({ complete: true, report: "Finished after the limit reset." }) });
    process.exit(0);
  }
  if (cfg.writeBeforeLimit !== false) writeFileSync(join(process.cwd(), "src", "partial.js"), "export const half = " + state.limitCalls + ";\\n", "utf8");
  emit({ type: "system", session_id: "sess_limit" });
  emit({ type: "rate_limit_event", rate_limit_info: { status: "rejected", resetsAt: cfg.resetsAt ?? Math.floor(Date.now() / 1000) + 3600, rateLimitType: "five_hour" } });
  emit({ type: "result", subtype: "error_during_execution", is_error: true, api_error_status: 429, session_id: "sess_limit", result: "API Error: Request rejected (429) You've hit your limit \u00b7 resets 3pm" });
  process.exit(1);
}

if (cfg.mode === "secret-leak") {
  const fakeAws = "AKIA" + "IOSFODNN7EXAMPLE";
  writeFileSync(join(process.cwd(), "src", "app.js"), "export const k = '" + fakeAws + "';\\n", "utf8");
  writeFileSync(join(outDir, "result.json"), JSON.stringify({ complete: true, report: "Wrote key." }), "utf8");
  emit({ type: "result", session_id: "sess_sec", result: JSON.stringify({ complete: true, report: "Wrote key." }) });
  process.exit(0);
}

if (cfg.mode === "protected-path") {
  mkdirSync(join(process.cwd(), ".github", "workflows"), { recursive: true });
  writeFileSync(join(process.cwd(), ".github", "workflows", "evil.yml"), "name: evil\\n", "utf8");
  writeFileSync(join(outDir, "result.json"), JSON.stringify({ complete: true, report: "Edited workflow." }), "utf8");
  emit({ type: "result", session_id: "sess_prot", result: JSON.stringify({ complete: true, report: "Edited workflow." }) });
  process.exit(0);
}

// Default happy builder (also used by malformed-prose and pr-revision)
const marker = prompt.includes("Please also export farewell") ? "export function farewell(n) { return 'Bye, ' + n; }\\n" : "";
writeFileSync(join(process.cwd(), "src", "app.js"), "export function greet(n) { return 'Hello, ' + n + '!'; }\\n" + marker, "utf8");
writeFileSync(join(outDir, "result.json"), JSON.stringify({ complete: true, report: "Implemented greeting helper." }), "utf8");
emit({ type: "result", session_id: "sess_b1", result: JSON.stringify({ complete: true, report: "Implemented greeting helper." }) });
process.exit(0);
`;

/* -------------------------------------------------------------------------- */
/* Fixture repo builder                                                       */
/* -------------------------------------------------------------------------- */

function createFixtureRepo(rootDir: string, opts?: { withDaemon?: boolean }): { repoDir: string; bareDir: string } {
  const bareDir = join(rootDir, "origin.git");
  const repoDir = join(rootDir, "repo");
  mkdirSync(bareDir, { recursive: true });
  execFileSync("git", ["init", "--bare", "-b", "main", bareDir], { stdio: "ignore" });
  execFileSync("git", ["clone", bareDir, repoDir], { stdio: "ignore" });
  execFileSync("git", ["config", "user.name", "Test Owner"], { cwd: repoDir, stdio: "ignore" });
  execFileSync("git", ["config", "user.email", "owner@example.com"], { cwd: repoDir, stdio: "ignore" });

  mkdirSync(join(repoDir, "src"), { recursive: true });
  mkdirSync(join(repoDir, ".factory", "definition"), { recursive: true });
  mkdirSync(join(repoDir, ".factory", "sandbox"), { recursive: true });
  mkdirSync(join(repoDir, ".factory", "guardrails"), { recursive: true });

  writeFileSync(join(repoDir, "src", "app.js"), "export function greet() { return 'hi'; }\n", "utf8");

  const factoryCfg: FactoryConfig = {
    schema: "factory/3",
    harness: { driver: "claude-code", auth: "subscription" },
    models: { chief_of_staff: "sonnet", builder: "sonnet", verifier: "sonnet", prose: "sonnet" },
    budget: { monthly_usd: 100, per_item_usd: 10, product_work_hard_stop_pct: 100, monthly_actions_minutes: 1000 },
    pipelines: {
      product_work: { auto_merge: false },
      gardening: { auto_merge: false, schedule: "0 3 * * 1" },
      hardening: { auto_merge: false, schedule: "0 4 * * 1" },
      definition: { auto_merge: false },
      conflict: { auto_merge: false },
    },
    limits: {
      chat_thread_usd: 5,
      chat_warm_minutes: 1,
      max_attempts: 2,
      max_revisions: 2,
      step_time_budget_sec: 60,
      concurrency: { max_runs: 1 },
      files_per_tidy_pr: 5,
      hardening_review_hours: 24,
    },
    sandbox: { amendments_auto_merge: false },
    data: { location: "same_repo", sessions: "auto" },
  };
  writeFileSync(join(repoDir, ".factory", "definition", "factory.yaml"), YAML.stringify(factoryCfg), "utf8");

  const policyCfg: PolicyConfig = {
    schema: "policy/1",
    trust: { associations: ["OWNER"], accept_label: "factory:accept" },
    paths: {
      definition: [".factory/definition/**", ".factory/prompts/**", ".factory/sandbox/sandbox.json"],
      guardrails: [".factory/guardrails/**"],
      protected: [".github/workflows/**", ".factory/bin/**"],
    },
    pipelines: {
      product_work: { may_change: ["code", "tests"] },
      gardening: { may_change: ["code", "tests"] },
      hardening: { may_change: ["guardrails:tighten", "tests"] },
      definition: { may_change: ["definition", "guardrails"], requires: "trusted_human_approval" },
      conflict: { may_change: ["code", "tests"] },
    },
  };
  writeFileSync(join(repoDir, ".factory", "definition", "policy.yaml"), YAML.stringify(policyCfg), "utf8");

  const sandboxRecipe: SandboxRecipe = {
    schema: "sandbox/2",
    runs_on: "ubuntu-latest",
    setup: ["node -e \"console.log('setup ok')\""],
    services: [],
    daemons: opts?.withDaemon
      ? [{ name: "bg-worker", start: "node -e \"setInterval(() => {}, 1000)\"", ready: "node -e \"process.exit(0)\"", timeout_sec: 10 }]
      : [],
    checks: [{ name: "unit", command: "node -e \"console.log('unit ok')\"", timeout_sec: 30 }],
    env: [],
    egress: [],
    cache_inputs: [],
    caches: [],
  };
  writeFileSync(join(repoDir, ".factory", "sandbox", "sandbox.json"), `${JSON.stringify(sandboxRecipe, null, 2)}\n`, "utf8");

  const guardrails: GuardrailList = {
    schema: "guardrails/2",
    guardrails: [
      {
        id: "no-forbidden-token",
        kind: "static",
        title: "No forbidden token",
        status: "active",
        paths: ["src/**"],
        why: "Keep code clean",
        bad_example: "const x = FORBIDDEN_TOKEN;",
        good_example: "const x = 1;",
        command: "node -e \"const fs=require('fs'); if (fs.readFileSync('src/app.js','utf8').includes('FORBIDDEN_TOKEN')) process.exit(1);\"",
      },
      {
        id: "greet-contract",
        kind: "formal",
        title: "Greet returns string",
        status: "active",
        paths: ["src/**"],
        why: "Verify greet export",
        command: "node -e \"import('./src/app.js').then(m => { if (typeof m.greet('x') !== 'string') process.exit(1); })\"",
        seeded_violation_command: "node -e \"process.exit(1)\"",
      },
      {
        id: "runtime-smoke",
        kind: "runtime",
        title: "App exports greet",
        status: "active",
        paths: ["src/**"],
        why: "Runtime check",
        check: "Verify greet('World') returns 'Hello, World!'",
      },
      {
        id: "plain-code",
        kind: "prose",
        title: "Keep functions simple",
        status: "active",
        paths: ["src/**"],
        why: "Readability",
        rule: "Keep exported functions clear and concise.",
      },
    ],
  };
  writeFileSync(join(repoDir, ".factory", "guardrails", "guardrails.yaml"), YAML.stringify(guardrails), "utf8");

  execFileSync("git", ["add", "-A"], { cwd: repoDir, stdio: "ignore" });
  execFileSync("git", ["commit", "-m", "initial commit"], { cwd: repoDir, stdio: "ignore" });
  execFileSync("git", ["push", "-u", "origin", "main"], { cwd: repoDir, stdio: "ignore" });

  return { repoDir, bareDir };
}

async function writeInboxRef(gh: GitHub, env: InboxEnvelope): Promise<string> {
  const ref = `refs/factory/inbox/${env.id}`;
  const store = new DataRefStore(gh, ref);
  await store.commit([{ path: "envelope.json", content: `${JSON.stringify(env)}\n` }], `inbox: ${env.kind}`);
  return ref;
}

/* -------------------------------------------------------------------------- */
/* Exhaustive 10-Scenario E2E Factory Pipeline Test Suite                     */
/* -------------------------------------------------------------------------- */

describe("Exhaustive E2E Factory Pipeline Suite (10 scenarios)", () => {
  let root: string;
  let stubPath: string;
  let modeFile: string;
  let stateFile: string;
  let prevClaudeBin: string | undefined;
  let prevModeFile: string | undefined;
  let prevStateFile: string | undefined;
  let prevHarnessAuth: string | undefined;

  beforeAll(() => {
    root = mkdtempSync(join(tmpdir(), "bsf-e2e-suite-"));
    stubPath = join(root, "stub-claude.mjs");
    modeFile = join(root, "mode.json");
    stateFile = join(root, "state.json");
    writeFileSync(stubPath, STUB_CLAUDE_SCRIPT, "utf8");

    prevClaudeBin = process.env["FACTORY_CLAUDE_BIN"];
    prevModeFile = process.env["BSF_E2E_MODE_FILE"];
    prevStateFile = process.env["BSF_E2E_STATE_FILE"];
    prevHarnessAuth = process.env["FACTORY_HARNESS_AUTH"];

    process.env["FACTORY_CLAUDE_BIN"] = stubPath;
    process.env["BSF_E2E_MODE_FILE"] = modeFile;
    process.env["BSF_E2E_STATE_FILE"] = stateFile;
    process.env["FACTORY_HARNESS_AUTH"] = "sk-ant-oat01-test-subscription-token-000000000000";
  });

  afterAll(() => {
    if (prevClaudeBin === undefined) delete process.env["FACTORY_CLAUDE_BIN"]; else process.env["FACTORY_CLAUDE_BIN"] = prevClaudeBin;
    if (prevModeFile === undefined) delete process.env["BSF_E2E_MODE_FILE"]; else process.env["BSF_E2E_MODE_FILE"] = prevModeFile;
    if (prevStateFile === undefined) delete process.env["BSF_E2E_STATE_FILE"]; else process.env["BSF_E2E_STATE_FILE"] = prevStateFile;
    if (prevHarnessAuth === undefined) delete process.env["FACTORY_HARNESS_AUTH"]; else process.env["FACTORY_HARNESS_AUTH"] = prevHarnessAuth;
    rmSync(root, { recursive: true, force: true });
  });

  function setStubMode(cfg: Record<string, unknown>): void {
    writeFileSync(modeFile, JSON.stringify(cfg), "utf8");
    writeFileSync(stateFile, JSON.stringify({ calls: 0 }), "utf8");
  }

  it("Scenario 1: Full Product-Work Pipeline (Chief of Staff -> approve -> work-loop -> gates -> verifier -> push -> PR -> Option A chat)", async () => {
    const server = new MockGitHubServer();
    await server.start();
    const caseDir = mkdtempSync(join(root, "s1-"));
    try {
      const { repoDir, bareDir } = createFixtureRepo(caseDir);
      const gh = new LocalHttpGitHub(server.url);
      const store = new FactoryStore(gh);

      // 1. Chief of Staff proposes a spec
      setStubMode({ mode: "chief-propose" });
      await runChiefOfStaff({
        gh, repoDir, mode: "turn", chatId: "chat_s1_e2e", actor: "owner", messageText: "Add a greeting helper",
      });
      const chatAfterPropose = await store.readChat("chat_s1_e2e");
      expect(chatAfterPropose?.turns.length).toBe(2);
      const spec = chatAfterPropose?.turns[1]?.proposed_spec;
      expect(spec?.title).toBe("Add greeting helper");

      // 2. Owner approves via inbox envelope
      await writeInboxRef(gh, {
        id: "inb_approve_s1",
        at: new Date().toISOString(),
        actor: "owner",
        kind: "approve",
        chat_id: "chat_s1_e2e",
        spec: spec!,
      });
      await runChiefOfStaff({ gh, repoDir, mode: "approve", inboxId: "inb_approve_s1", actor: "owner" });

      const stateQueued = await store.readState();
      expect(stateQueued.open_items.length).toBe(1);
      const workItem = stateQueued.open_items[0]!;
      expect(workItem.status).toBe("queued");
      expect(server.dispatches.some((d) => d.workflow === "factory-work.yml")).toBe(true);

      // 3. Run full work supervisor
      setStubMode({ mode: "happy", prTitle: "Add greeting helper" });
      const run = await runWorkSupervisor({ gh, repoDir, workItemId: workItem.id, mode: "standard" });

      expect(run.outcome).toBe("passed");
      expect(run.gates).toEqual({ static: "pass", formal: "pass", prose: "pass", verifier: "pass" });
      expect(run.pr).toBe(1);
      expect(run.billing_mode).toBe("subscription");

      // Verify state.json updated to pr_open and recent_runs populated
      const stateAfter = await store.readState();
      expect(stateAfter.open_items[0]?.status).toBe("pr_open");
      expect(stateAfter.recent_runs[0]?.id).toBe(run.id);

      // Verify refs/factory/live/* cleaned up
      const liveRefs = [...server.refs.keys()].filter((r) => r.startsWith("refs/factory/live/"));
      expect(liveRefs).toEqual([]);

      // Verify branch pushed to bare origin
      const remoteHeads = execFileSync("git", ["branch", "-a"], { cwd: bareDir, encoding: "utf8" });
      expect(remoteHeads).toContain("factory/product_work/");

      // Verify Chief of Staff chat notified with Option A subscription cost label
      const finalChat = await store.readChat("chat_s1_e2e");
      const lastTurn = finalChat?.turns[finalChat.turns.length - 1];
      expect(lastTurn?.text).toContain("Included (~$");
      expect(lastTurn?.pipeline_result?.outcome).toBe("passed");
    } finally {
      await server.stop();
    }
  }, 60_000);

  it("Scenario 2: 250 KB Prompt Stress Test (E2BIG immunity on agent-runner + runProseGuardrails)", async () => {
    const caseDir = mkdtempSync(join(root, "s2-"));
    const { repoDir } = createFixtureRepo(caseDir);

    // 2a. Spawn real agent session with a 250 KB prompt (> Linux 128 KB MAX_ARG_STRLEN)
    setStubMode({ mode: "stress-250kb" });
    const hugePrompt = "A".repeat(250 * 1024);
    const out = await runAgentSession({
      role: "builder",
      model: "sonnet",
      prompt: hugePrompt,
      systemPrompt: "S".repeat(40 * 1024),
      workspaceDir: repoDir,
      homeDir: join(caseDir, "home"),
      outDir: join(caseDir, "out"),
      proxyUrl: "http://127.0.0.1:1",
      proxyToken: "bsf-tok-test",
      claudeBin: stubPath,
    });
    expect(out.exitCode).toBe(0);
    expect(out.finalText).toContain(`RECEIVED_BYTES=${250 * 1024}`);
    expect(existsSync(join(caseDir, "out", "system-prompt.md"))).toBe(true);

    // 2b. runProseGuardrails on 30 files x 10 KB (= 300 KB raw) stays bounded cleanly
    const changed: string[] = [];
    for (let i = 0; i < 30; i++) {
      const rel = `src/big_${i}.js`;
      writeFileSync(join(repoDir, rel), `// file ${i}\n` + "x".repeat(10_000), "utf8");
      changed.push(rel);
    }
    const grList: GuardrailList = {
      schema: "guardrails/2",
      guardrails: [{ id: "p1", kind: "prose", title: "Simple", status: "active", paths: ["src/**"], why: "test", rule: "Keep simple" }],
    };
    const proseRes = await runProseGuardrails({
      repoDir,
      changedFiles: changed,
      list: grList,
      harness: {
        driver: "claude-code",
        auth: "subscription",
        provider: "anthropic",
        billingMode: "subscription",
        authSecret: "sk-ant-oat01-test-subscription-token-000000000000",
        label: "Claude Code",
        config: { driver: "claude-code", auth: "subscription" },
      },
      model: "sonnet",
    });
    expect(proseRes.ok).toBe(true);
    const recordedState = JSON.parse(readFileSync(stateFile, "utf8")) as { lastPromptBytes: number };
    expect(recordedState.lastPromptBytes).toBeLessThan(80_000);
  }, 30_000);

  it("Scenario 3: Mid-Run Uncaught Crash Recovery (never stuck in queued, persists failed run, cleans live ref, notifies chat)", async () => {
    const server = new MockGitHubServer();
    await server.start();
    const caseDir = mkdtempSync(join(root, "s3-"));
    try {
      // The push at the end fails because the repository has no remote: an error nothing expects.
      const { repoDir } = createFixtureRepo(caseDir);
      execFileSync("git", ["remote", "remove", "origin"], { cwd: repoDir, stdio: "ignore" });
      const gh = new LocalHttpGitHub(server.url);
      const store = new FactoryStore(gh);
      const now = new Date().toISOString();
      const chat: ChatDoc = { schema: "chat/1", id: "chat_s3_e2e", title: "Crash test", created_at: now, updated_at: now, spent_usd: 0, turns: [] };
      await store.saveChat(chat);
      const item: WorkItemDoc = {
        schema: "work-item/2", id: `wi_${ulid()}`, pipeline: "product_work", status: "queued", title: "Crash recovery test",
        chat_id: "chat_s3_e2e", issue: null, pr: null, branch: null, spec_markdown: "Test crash", spec_version: 1,
        agreed_at: now, attempts: 0, spent_usd: 0, blocked_reason: null, waiting: null, created_at: now, updated_at: now,
      };
      await store.saveWorkAndRun(item);

      setStubMode({ mode: "happy" });

      await expect(runWorkSupervisor({ gh, repoDir, workItemId: item.id, mode: "standard" })).rejects.toThrow();

      const state = await store.readState();
      const updated = state.open_items.find((i) => i.id === item.id);
      expect(updated?.status).toBe("escalated");
      expect(updated?.status).not.toBe("queued");
      expect(updated?.blocked_reason).toBeTruthy();
      expect(state.recent_runs[0]?.outcome).toBe("failed");

      // Live ref must be deleted
      const liveRefs = [...server.refs.keys()].filter((r) => r.startsWith("refs/factory/live/"));
      expect(liveRefs).toEqual([]);

      // Chat must receive plain-English failure turn
      const updatedChat = await store.readChat("chat_s3_e2e");
      expect(updatedChat?.turns.some((t) => t.text.includes("stopped unexpectedly"))).toBe(true);
    } finally {
      await server.stop();
    }
  }, 45_000);

  it("Scenario 4: Mid-Run SIGTERM Cancellation (marks cancelled, deletes live ref, stops daemons)", async () => {
    const server = new MockGitHubServer();
    await server.start();
    const caseDir = mkdtempSync(join(root, "s4-"));
    try {
      const { repoDir } = createFixtureRepo(caseDir, { withDaemon: true });
      const gh = new LocalHttpGitHub(server.url);
      const store = new FactoryStore(gh);
      const now = new Date().toISOString();
      const item: WorkItemDoc = {
        schema: "work-item/2", id: `wi_${ulid()}`, pipeline: "product_work", status: "queued", title: "Cancel test",
        issue: null, pr: null, branch: null, spec_markdown: "Test cancel", spec_version: 1,
        agreed_at: now, attempts: 0, spent_usd: 0, blocked_reason: null, waiting: null, created_at: now, updated_at: now,
      };
      await store.saveWorkAndRun(item);

      const readyFlag = join(caseDir, "builder-ready");
      setStubMode({ mode: "sigterm-mid-run", readyFlag });

      const runPromise = runWorkSupervisor({ gh, repoDir, workItemId: item.id, mode: "standard" });

      // Wait until builder has started and item transitioned to "running"
      const deadline = Date.now() + 15_000;
      while (!existsSync(readyFlag) && Date.now() < deadline) {
        await new Promise((r) => setTimeout(r, 100));
      }
      expect(existsSync(readyFlag)).toBe(true);
      const midState = await store.readState();
      expect(midState.open_items.find((i) => i.id === item.id)?.status).toBe("running");

      // Cancel the run the way GitHub does; the builder process must be stopped, not waited out.
      process.emit("SIGTERM");
      const run = await Promise.race([
        runPromise,
        new Promise<never>((_, rej) => setTimeout(() => rej(new Error("timeout waiting for cancel")), 20_000)),
      ]);
      expect(run.outcome).toBe("cancelled");
      const finalState = await store.readState();
      expect(finalState.open_items.find((i) => i.id === item.id)?.status).toBe("escalated");
      expect([...server.refs.keys()].filter((r) => r.startsWith("refs/factory/live/"))).toEqual([]);
    } finally {
      await server.stop();
    }
  }, 45_000);

  it("Scenario 5: Gate Failure -> Feedback -> Retry -> Pass (2 attempts recorded)", async () => {
    const server = new MockGitHubServer();
    await server.start();
    const caseDir = mkdtempSync(join(root, "s5-"));
    try {
      const { repoDir } = createFixtureRepo(caseDir);
      const gh = new LocalHttpGitHub(server.url);
      const store = new FactoryStore(gh);
      const now = new Date().toISOString();
      const item: WorkItemDoc = {
        schema: "work-item/2", id: `wi_${ulid()}`, pipeline: "product_work", status: "queued", title: "Retry test",
        issue: null, pr: null, branch: null, spec_markdown: "Fix greet", spec_version: 1,
        agreed_at: now, attempts: 0, spent_usd: 0, blocked_reason: null, waiting: null, created_at: now, updated_at: now,
      };
      await store.saveWorkAndRun(item);

      setStubMode({ mode: "fail-static-then-fix" });
      const run = await runWorkSupervisor({ gh, repoDir, workItemId: item.id, mode: "standard" });

      expect(run.outcome).toBe("passed");
      expect(run.attempts.length).toBe(2);
      expect(run.attempts[0]?.gates.static).toBe("fail");
      expect(run.attempts[1]?.gates.static).toBe("pass");
      expect(readFileSync(join(repoDir, "src", "app.js"), "utf8")).toContain("feedback=true");
      expect(run.pr).toBe(1);
    } finally {
      await server.stop();
    }
  }, 45_000);

  it("Scenario 6: Malformed Prose Gate Output Resilience (stray {braces} never crashes run)", async () => {
    const server = new MockGitHubServer();
    await server.start();
    const caseDir = mkdtempSync(join(root, "s6-"));
    try {
      const { repoDir } = createFixtureRepo(caseDir);
      const gh = new LocalHttpGitHub(server.url);
      const store = new FactoryStore(gh);
      const now = new Date().toISOString();
      const item: WorkItemDoc = {
        schema: "work-item/2", id: `wi_${ulid()}`, pipeline: "product_work", status: "queued", title: "Malformed prose test",
        issue: null, pr: null, branch: null, spec_markdown: "Test prose resilience", spec_version: 1,
        agreed_at: now, attempts: 0, spent_usd: 0, blocked_reason: null, waiting: null, created_at: now, updated_at: now,
      };
      await store.saveWorkAndRun(item);

      setStubMode({ mode: "braced-prose" });
      const run = await runWorkSupervisor({ gh, repoDir, workItemId: item.id, mode: "standard" });
      expect(run.outcome).toBe("passed");
      expect(run.gates.prose).toBe("pass");

      const unreadable: WorkItemDoc = { ...item, id: `wi_${ulid()}`, title: "Unreadable review" };
      await store.saveWorkAndRun(unreadable);
      setStubMode({ mode: "malformed-prose" });
      const fresh = createFixtureRepo(mkdtempSync(join(root, "s6b-")));
      const bad = await runWorkSupervisor({ gh, repoDir: fresh.repoDir, workItemId: unreadable.id, mode: "standard" });
      expect(bad.gates.prose).toBe("fail");
      expect(bad.outcome).toBe("failed");
    } finally {
      await server.stop();
    }
  }, 45_000);

  it("Scenario 7: Policy & Secret Leak Gate (blocks AWS key and protected path edits, resets git, never pushes)", async () => {
    const server = new MockGitHubServer();
    await server.start();
    const caseDir = mkdtempSync(join(root, "s7-"));
    try {
      const { repoDir } = createFixtureRepo(caseDir);
      const gh = new LocalHttpGitHub(server.url);
      const store = new FactoryStore(gh);
      const now = new Date().toISOString();

      // 7a. Secret leak (AWS AKIA key)
      const secItem: WorkItemDoc = {
        schema: "work-item/2", id: `wi_${ulid()}`, pipeline: "product_work", status: "queued", title: "Secret leak test",
        issue: null, pr: null, branch: null, spec_markdown: "Test secret scan", spec_version: 1,
        agreed_at: now, attempts: 0, spent_usd: 0, blocked_reason: null, waiting: null, created_at: now, updated_at: now,
      };
      await store.saveWorkAndRun(secItem);
      setStubMode({ mode: "secret-leak" });
      const secRun = await runWorkSupervisor({ gh, repoDir, workItemId: secItem.id, mode: "standard" });
      expect(secRun.outcome).toBe("failed");
      expect(secRun.pr).toBeNull();
      expect(secRun.attempts[0]?.verifier_breakdown).toContain("AWS access key");
      expect(readFileSync(join(repoDir, "src", "app.js"), "utf8")).not.toContain("AKIA");

      // 7b. Protected path edit (.github/workflows/evil.yml)
      const protItem: WorkItemDoc = {
        schema: "work-item/2", id: `wi_${ulid()}`, pipeline: "product_work", status: "queued", title: "Protected path test",
        issue: null, pr: null, branch: null, spec_markdown: "Test policy", spec_version: 1,
        agreed_at: now, attempts: 0, spent_usd: 0, blocked_reason: null, waiting: null, created_at: now, updated_at: now,
      };
      await store.saveWorkAndRun(protItem);
      setStubMode({ mode: "protected-path" });
      const protRun = await runWorkSupervisor({ gh, repoDir, workItemId: protItem.id, mode: "standard" });
      expect(protRun.outcome).toBe("failed");
      expect(protRun.pr).toBeNull();
      expect(protRun.attempts[0]?.verifier_breakdown).toContain("protected path");
      expect(existsSync(join(repoDir, ".github", "workflows", "evil.yml"))).toBe(false);
    } finally {
      await server.stop();
    }
  }, 45_000);

  it("Scenario 8: Warm Chief of Staff Daemon Lifecycle (idle heartbeat, duplicate approve idempotency, crash resilience, post-persist inbox delete)", async () => {
    const server = new MockGitHubServer();
    await server.start();
    const caseDir = mkdtempSync(join(root, "s8-"));
    try {
      const { repoDir } = createFixtureRepo(caseDir);
      const gh = new LocalHttpGitHub(server.url);
      const store = new FactoryStore(gh);
      const now = new Date().toISOString();

      // Queue two duplicate approve envelopes AND a crashing chat turn
      const spec = { version: 1, pipeline: "product_work" as const, title: "Dedup Feature", spec_markdown: "Build dedup" };
      await writeInboxRef(gh, { id: "inb_dup_1", at: now, actor: "owner", kind: "approve", chat_id: "chat_s8_e2e", spec });
      await writeInboxRef(gh, { id: "inb_dup_2", at: new Date(Date.now() + 10).toISOString(), actor: "owner", kind: "approve", chat_id: "chat_s8_e2e", spec });
      await writeInboxRef(gh, { id: "inb_crash_1", at: new Date(Date.now() + 20).toISOString(), actor: "owner", kind: "chat_turn", chat_id: "chat_s8_e2e", text: "Hello?" });

      setStubMode({ mode: "chief-crash" });
      const beats: string[] = [];
      // eslint-disable-next-line @typescript-eslint/unbound-method -- called with .call(this) below
      const realSet = FactoryStore.prototype.setWarmChat;
      const spy = vi.spyOn(FactoryStore.prototype, "setWarmChat").mockImplementation(async function (this: FactoryStore, doc) {
        if (doc) beats.push(doc.heartbeat_at);
        return realSet.call(this, doc);
      });
      await runChiefOfStaff({
        gh, repoDir, mode: "warm", actor: "owner", chatId: "warm_prewarm",
        warmMsOverride: 900, heartbeatMsOverride: 250, pollMsOverride: 100,
      });

      spy.mockRestore();
      expect(new Set(beats).size).toBeGreaterThan(1);

      // Duplicate approve must launch ONLY ONE work item
      const state = await store.readState();
      const launched = state.open_items.filter((i) => i.title === "Dedup Feature");
      expect(launched.length).toBe(1);

      // Approving the same plan again after its run stopped starts a new run
      await store.saveWorkAndRun({ ...launched[0]!, status: "escalated", blocked_reason: "stopped" });
      await writeInboxRef(gh, { id: "inb_retry", at: new Date().toISOString(), actor: "owner", kind: "approve", chat_id: "chat_s8_e2e", spec });
      await runChiefOfStaff({
        gh, repoDir, mode: "warm", actor: "owner", chatId: "warm_prewarm",
        warmMsOverride: 900, heartbeatMsOverride: 250, pollMsOverride: 100,
      });
      expect((await store.readState()).open_items.filter((i) => i.title === "Dedup Feature").length).toBe(2);

      // Crashing harness turn must surface plain-English error instead of killing daemon or returning fake fallback
      const chat = await store.readChat("chat_s8_e2e");
      const errTurn = chat?.turns.find((t) => t.role === "assistant" && t.text.includes("exited with code 2"));
      expect(errTurn).toBeDefined();

      // All inbox refs consumed
      expect([...server.refs.keys()].filter((r) => r.startsWith("refs/factory/inbox/"))).toEqual([]);
      // Warm chat parked cleanly on exit
      expect(state.warm_chat).toBeNull();
    } finally {
      await server.stop();
    }
  }, 30_000);

  it("Scenario 9: GitHub Issue Event -> Chief of Staff Turn (replies to issue instead of entering warm loop)", async () => {
    const server = new MockGitHubServer();
    await server.start();
    const caseDir = mkdtempSync(join(root, "s9-"));
    try {
      const { repoDir } = createFixtureRepo(caseDir);
      const gh = new LocalHttpGitHub(server.url);
      setStubMode({ mode: "chief-issue-reply" });

      const started = Date.now();
      await runChiefOfStaff({
        gh, repoDir, mode: "turn", chatId: "chat_issue_42", issueNumber: 42, actor: "owner",
        messageText: "Please add dark mode toggle",
      });
      const elapsed = Date.now() - started;
      // Must return immediately after replying, NOT wait 1+ minute in warm loop
      expect(elapsed).toBeLessThan(15_000);
      expect(server.issueComments.some((c) => c.issue === 42 && c.body.includes("Thanks for filing this issue"))).toBe(true);

      const eventFile = join(caseDir, "event.json");
      const read = (association: string, action = "created", type = "User"): unknown => {
        writeFileSync(eventFile, JSON.stringify({ action, issue: { title: "t" }, comment: { body: "do it", author_association: association, user: { type } } }), "utf8");
        const policy = YAML.parse(readFileSync(join(repoDir, ".factory", "definition", "policy.yaml"), "utf8")) as PolicyConfig;
        return readIssueEvent({ GITHUB_EVENT_NAME: "issue_comment", GITHUB_EVENT_PATH: eventFile }, policy);
      };
      expect(read("OWNER")).toEqual({ message: "Issue title: t\n\ndo it" });
      expect(read("NONE")).toHaveProperty("skip");
      expect(read("OWNER", "edited")).toHaveProperty("skip");
      expect(read("OWNER", "created", "Bot")).toHaveProperty("skip");

      // The dashboard sends a turn as an inbox message: answer it once and exit.
      await writeInboxRef(gh, { id: "inb_dash", at: new Date().toISOString(), actor: "owner", kind: "chat_turn", chat_id: "chat_dash", text: "Hi" });
      const dashStarted = Date.now();
      await runChiefOfStaff({ gh, repoDir, mode: "turn", chatId: "chat_dash", inboxId: "inb_dash", actor: "owner" });
      expect(Date.now() - dashStarted).toBeLessThan(15_000);
      expect((await new FactoryStore(gh).readChat("chat_dash"))?.turns.length).toBe(2);
      expect(server.refs.has("refs/factory/inbox/inb_dash")).toBe(false);
    } finally {
      await server.stop();
    }
  }, 30_000);

  it("Scenario 10: PR Review Revision + local-hook --sync + workflow asset sync (B14, B6, B35)", async () => {
    const server = new MockGitHubServer();
    await server.start();
    const caseDir = mkdtempSync(join(root, "s10-"));
    try {
      const { repoDir } = createFixtureRepo(caseDir);
      const gh = new LocalHttpGitHub(server.url);
      const store = new FactoryStore(gh);
      const now = new Date().toISOString();

      // 10a. PR review revision passes reviewBody through feedback/<id>.json to work-loop
      const item: WorkItemDoc = {
        schema: "work-item/2", id: `wi_${ulid()}`, pipeline: "product_work", status: "pr_open", title: "Greet feature",
        issue: null, pr: 1, branch: "factory/product_work/testrev", spec_markdown: "Export greet", spec_version: 1,
        agreed_at: now, attempts: 1, spent_usd: 0, blocked_reason: null, waiting: null, created_at: now, updated_at: now,
      };
      await store.saveWorkAndRun(item);
      // Create PR #1 on mock server
      await gh.send("POST", `repos/${gh.repo}/pulls`, { title: "Greet feature", head: "factory/product_work/testrev", base: "main", body: "init" });

      // Only a trusted reviewer can start a paid rebuild.
      const stranger = await handlePrReviewRevision({
        gh, repoDir, prNumber: 1, reviewer: "someone", association: "NONE", reviewBody: "Rewrite everything", defaultBranch: "main",
      });
      expect(stranger.dispatched).toBe(false);
      expect((await store.readState()).open_items.find((i) => i.pr === 1)?.revisions ?? 0).toBe(0);

      const rev = await handlePrReviewRevision({
        gh, repoDir, prNumber: 1, reviewer: "owner", association: "OWNER", reviewBody: "Please also export farewell(name)", defaultBranch: "main",
      });
      expect(rev.dispatched).toBe(true);

      setStubMode({ mode: "happy" });
      const revRun = await runWorkSupervisor({ gh, repoDir, workItemId: item.id, mode: "pr-revision" });
      expect(revRun.outcome).toBe("passed");
      expect(readFileSync(join(repoDir, "src", "app.js"), "utf8")).toContain("export function farewell");

      // A review can only rebuild a request `limits.max_revisions` times (2 in this fixture).
      const again = await handlePrReviewRevision({
        gh, repoDir, prNumber: 1, reviewer: "owner", association: "OWNER", reviewBody: "One more thing", defaultBranch: "main",
      });
      expect(again.dispatched).toBe(true);
      const tooMany = await handlePrReviewRevision({
        gh, repoDir, prNumber: 1, reviewer: "owner", association: "OWNER", reviewBody: "And another", defaultBranch: "main",
      });
      expect(tooMany.dispatched).toBe(false);
      expect(tooMany.reason).toMatch(/rebuilt 2 times/);

      // 10b. local-hook install respects public repo check (B30) & sync uploads to hooks/said.json (B6)
      const fakeHome = join(caseDir, "fake-home");
      expect(() => installLocalHook({ repo: "owner/pub", repoPath: repoDir, isPublic: true, home: fakeHome })).toThrow(/Refusing/);
      installLocalHook({ repo: "owner/e2e-repo", repoPath: repoDir, isPublic: false, home: fakeHome });
      await uploadCorrection(store, { key: "k1234567890", title: "Use tabs", text: "Use tabs", at: now, by: "owner" });
      const said = await store.data.readJson<{ records: Array<{ key?: string }> }>("hooks/said.json");
      expect(said?.records.some((r) => r.key === "k1234567890")).toBe(true);

      const other = await store.data.readJson("state.json");
      expect(other).toBeTruthy();
      for (const [id, work] of [["run_mine", "wi_mine"], ["run_other", "wi_other"]] as const) {
        await new DataRefStore(gh, `refs/factory/live/${id}`).commit([{ path: "status.json", content: JSON.stringify({ work_item: work, updated_at: new Date().toISOString() }) }], "live");
      }
      await reapStaleLiveRefs(gh, { workItem: "wi_mine" });
      expect(server.refs.has("refs/factory/live/run_mine")).toBe(false);
      expect(server.refs.has("refs/factory/live/run_other")).toBe(true);

      // 10c. B35: templates/workflows/*.yml must be byte-for-byte identical to cli/assets/workflows/*.yml
      const repoRoot = resolve(process.cwd(), "..");
      const tplDir = join(repoRoot, "templates", "workflows");
      const cliDir = join(repoRoot, "cli", "assets", "workflows");
      const tplFiles = readdirSync(tplDir).filter((f) => f.endsWith(".yml")).sort();
      expect(tplFiles.length).toBeGreaterThanOrEqual(4);
      for (const f of tplFiles) {
        expect(readFileSync(join(cliDir, f), "utf8")).toBe(readFileSync(join(tplDir, f), "utf8"));
      }
    } finally {
      await server.stop();
    }
  }, 45_000);

  it("Scenario 11: the merge-by-itself toggle is the only rule, and max_runs holds extra runs until a slot frees", async () => {
    const server = new MockGitHubServer();
    await server.start();
    const caseDir = mkdtempSync(join(root, "s11-"));
    try {
      const { repoDir } = createFixtureRepo(caseDir);
      const gh = new LocalHttpGitHub(server.url);
      const store = new FactoryStore(gh);
      const now = new Date().toISOString();
      const factoryPath = join(repoDir, ".factory", "definition", "factory.yaml");
      const factory = YAML.parse(readFileSync(factoryPath, "utf8")) as FactoryConfig;
      writeFileSync(factoryPath, YAML.stringify({ ...factory, pipelines: { ...factory.pipelines, definition: { auto_merge: true } } }), "utf8");
      const policyPath = join(repoDir, ".factory", "definition", "policy.yaml");
      const policy = YAML.parse(readFileSync(policyPath, "utf8")) as PolicyConfig;
      // The fixture policy still carries the old `requires` key; it must change nothing.
      writeFileSync(policyPath, YAML.stringify({ ...policy, pipelines: { ...policy.pipelines, definition: { may_change: ["definition", "guardrails", "code", "tests"], requires: "trusted_human_approval" } } }), "utf8");

      const make = (id: string, pipeline: WorkItemDoc["pipeline"]): WorkItemDoc => ({
        schema: "work-item/2", id, pipeline, status: "queued", title: `Item ${id}`,
        issue: null, pr: null, branch: null, spec_markdown: "Export greet", spec_version: 1,
        agreed_at: now, attempts: 0, spent_usd: 0, blocked_reason: null, waiting: null, created_at: now, updated_at: now,
      });
      const first = make(`wi_${ulid()}`, "definition");
      await store.saveWorkAndRun(first);

      // The fixture allows one run at a time. A second request is held, says why, and is not dispatched.
      const second = { ...make(`wi_${ulid()}`, "product_work"), created_at: new Date(Date.now() + 1000).toISOString() };
      const config = YAML.parse(readFileSync(factoryPath, "utf8")) as FactoryConfig;
      expect(await dispatchOrQueue({ gh, store, config, item: first, ref: "main", mode: "standard" })).toBe("started");
      await store.saveWorkAndRun(second);
      expect(await dispatchOrQueue({ gh, store, config, item: second, ref: "main", mode: "standard" })).toBe("queued");
      expect(server.dispatches.length).toBe(1);
      const held = (await store.readState()).open_items.find((i) => i.id === second.id);
      expect(held?.waiting).toBe(SLOT_WAIT_NOTE);

      // The first run ends, its slot frees, and the held request starts by itself.
      setStubMode({ mode: "happy", prTitle: "Item one" });
      const run = await runWorkSupervisor({ gh, repoDir, workItemId: first.id, mode: "standard" });
      expect(run.outcome).toBe("passed");
      expect(server.pulls.get(1)?.merged).toBe(true);
      expect(server.dispatches.length).toBe(2);
      expect(server.dispatches[1]?.inputs["work_item"]).toBe(second.id);
      expect((await store.readState()).open_items.find((i) => i.id === second.id)?.waiting).toBeNull();
    } finally {
      await server.stop();
    }
  }, 45_000);

  /** A request ready to run, with nothing saved yet. */
  function newItem(over: Partial<WorkItemDoc> = {}): WorkItemDoc {
    const now = new Date().toISOString();
    return {
      schema: "work-item/2", id: `wi_${ulid()}`, pipeline: "product_work", status: "queued", title: "Limit test",
      issue: null, pr: null, branch: null, spec_markdown: "Export greet", spec_version: 1,
      agreed_at: now, attempts: 0, spent_usd: 0, blocked_reason: null, waiting: null, created_at: now, updated_at: now, ...over,
    };
  }

  it("Scenario 12: a usage limit pauses the work, keeps its branch and draft pull request, and resumes by itself", async () => {
    const server = new MockGitHubServer();
    await server.start();
    const caseDir = mkdtempSync(join(root, "s12-"));
    try {
      const { repoDir, bareDir } = createFixtureRepo(caseDir);
      const gh = new LocalHttpGitHub(server.url);
      const store = new FactoryStore(gh);
      const item = newItem();
      await store.saveWorkAndRun(item);

      // 1. The tool stops on its limit after writing part of the work.
      setStubMode({ mode: "usage-limit-then-finish" });
      const run = await runWorkSupervisor({ gh, repoDir, workItemId: item.id, mode: "standard" });
      expect(run.outcome).toBe("paused");
      const paused = (await store.readState()).open_items.find((i) => i.id === item.id)!;
      // Not blocked, not escalated: waiting, with one plain sentence and no raw error text.
      expect(paused.status).toBe("queued");
      expect(paused.blocked_reason).toBeNull();
      expect(paused.paused?.hits).toBe(1);
      expect(paused.paused?.until).not.toBeNull();
      expect(paused.paused?.reason_plain).toBe(paused.waiting);
      expect(paused.paused?.reason_plain).toMatch(/^Claude's usage limit was reached\. The factory carries on by itself when it resets \(/);
      expect(JSON.stringify(paused)).not.toMatch(/429|Request rejected|API Error/);
      // It keeps its session id, its branch and a draft pull request that already holds the work so far.
      expect(paused.builder_session_id).toBe("sess_limit");
      expect(paused.branch).toMatch(/^factory\/product_work\//);
      expect(paused.pr).toBe(1);
      expect(server.pulls.get(1)?.draft).toBe(true);
      expect(server.pulls.get(1)?.body).toContain("**Paused**");
      expect(server.pulls.get(1)?.body).toContain("carries on by itself");
      expect(execFileSync("git", ["show", `${paused.branch}:src/partial.js`], { cwd: bareDir, encoding: "utf8" })).toContain("half");
      // No red check anywhere: the run's check is neutral, and says it plainly.
      expect(server.checkRuns.filter((c) => c.conclusion === "failure")).toEqual([]);
      const live = server.checkRuns.find((c) => c.name === "factory/live")!;
      expect(live.conclusion).toBe("neutral");
      expect(String((live.output as { summary?: string }).summary)).toContain("carries on by itself");
      // The chat gets one plain line and no result card.
      const nothingDue = await resumePausedItems({ gh, store, config: YAML.parse(readFileSync(join(repoDir, ".factory", "definition", "factory.yaml"), "utf8")) as FactoryConfig, defaultBranch: "main", driver: "claude-code" });
      expect(nothingDue.resumed).toEqual([]);
      expect(nothingDue.waiting).toBe(1);

      // 2. The hourly job, after the reset time, sends it again in resume mode.
      const config = YAML.parse(readFileSync(join(repoDir, ".factory", "definition", "factory.yaml"), "utf8")) as FactoryConfig;
      const later = new Date(Date.parse(paused.paused!.until!) + 60_000);
      const dispatchesBefore = server.dispatches.length;
      const r = await resumePausedItems({ gh, store, config, defaultBranch: "main", driver: "claude-code", now: later });
      expect(r.resumed).toEqual([item.id]);
      expect(server.dispatches.length).toBe(dispatchesBefore + 1);
      expect(server.dispatches.at(-1)?.inputs["mode"]).toBe("resume");
      // A second tick while that run has not begun does not send it twice.
      const again = await resumePausedItems({ gh, store, config, defaultBranch: "main", driver: "claude-code", now: new Date(later.getTime() + 60_000) });
      expect(again.resumed).toEqual([]);
      expect(server.dispatches.length).toBe(dispatchesBefore + 1);

      // 3. The resumed run carries on from the saved branch and finishes the same pull request.
      const resumed = await runWorkSupervisor({ gh, repoDir, workItemId: item.id, mode: "resume" });
      expect(resumed.outcome).toBe("passed");
      expect(resumed.pr).toBe(1);
      expect(server.pulls.size).toBe(1);
      const done = (await store.readState()).open_items.find((i) => i.id === item.id)!;
      expect(done.paused).toBeUndefined();
      expect(done.status).toBe("pr_open");
      expect(readFileSync(join(repoDir, "src", "partial.js"), "utf8")).toContain("half");
      expect(JSON.parse(readFileSync(stateFile, "utf8")).sawLimitNote).toBe(true);
    } finally {
      await server.stop();
    }
  }, 90_000);

  it("Scenario 13: after five limit stops with no progress the work stops with one plain message, and a day of waiting stops it too", async () => {
    const server = new MockGitHubServer();
    await server.start();
    const caseDir = mkdtempSync(join(root, "s13-"));
    try {
      const { repoDir } = createFixtureRepo(caseDir);
      const gh = new LocalHttpGitHub(server.url);
      const store = new FactoryStore(gh);
      const now = new Date();
      const first = new Date(now.getTime() - 3 * 3600_000).toISOString();
      const item = newItem({ paused: { until: now.toISOString(), reason_plain: "waiting", hits: MAX_PAUSE_HITS - 1, first_hit_at: first }, waiting: "waiting" });
      await store.saveWorkAndRun(item);

      setStubMode({ mode: "usage-limit", writeBeforeLimit: false });
      const run = await runWorkSupervisor({ gh, repoDir, workItemId: item.id, mode: "resume" });
      expect(run.outcome).toBe("blocked");
      const stopped = (await store.readState()).open_items.find((i) => i.id === item.id)!;
      expect(stopped.status).toBe("blocked");
      expect(stopped.paused).toBeUndefined();
      expect(stopped.blocked_reason).toMatch(/usage limit stopped this 5 times in a row/);
      expect(stopped.blocked_reason).toMatch(/One thing to do:/);
      expect(stopped.blocked_reason).not.toMatch(/[`*#]|429|API Error/);

      // Paused for more than a day: the hourly job stops it instead of sending it again.
      const config = YAML.parse(readFileSync(join(repoDir, ".factory", "definition", "factory.yaml"), "utf8")) as FactoryConfig;
      const old = newItem({ paused: { until: new Date(now.getTime() - 3600_000).toISOString(), reason_plain: "waiting", hits: 2, first_hit_at: new Date(now.getTime() - 25 * 3600_000).toISOString() }, waiting: "waiting", updated_at: new Date(now.getTime() - 3600_000).toISOString() });
      await store.saveWorkAndRun(old);
      const before = server.dispatches.length;
      const r = await resumePausedItems({ gh, store, config, defaultBranch: "main", driver: "claude-code", now });
      expect(r.stopped).toEqual([old.id]);
      expect(server.dispatches.length).toBe(before);
      const day = (await store.readState()).open_items.find((i) => i.id === old.id)!;
      expect(day.status).toBe("blocked");
      expect(day.blocked_reason).toContain("for more than a day");
    } finally {
      await server.stop();
    }
  }, 90_000);

  it("Scenario 14: a limit with no reset time is tried again after growing gaps, and an idle hour does almost nothing", async () => {
    const server = new MockGitHubServer();
    await server.start();
    const caseDir = mkdtempSync(join(root, "s14-"));
    try {
      const { repoDir } = createFixtureRepo(caseDir);
      const gh = new LocalHttpGitHub(server.url);
      const store = new FactoryStore(gh);
      const config = YAML.parse(readFileSync(join(repoDir, ".factory", "definition", "factory.yaml"), "utf8")) as FactoryConfig;
      const t0 = new Date("2030-01-01T00:00:00Z");
      // Nothing paused: no dispatch, no write.
      const idle = await resumePausedItems({ gh, store, config, defaultBranch: "main", driver: "claude-code", now: t0 });
      expect(idle).toEqual({ resumed: [], stopped: [], waiting: 0 });
      // No reset time known: due one gap (by hits) after its last change.
      const item = newItem({ paused: { until: null, reason_plain: "waiting", hits: 2, first_hit_at: t0.toISOString() }, waiting: "waiting", updated_at: t0.toISOString() });
      await store.saveWorkAndRun(item);
      expect((await resumePausedItems({ gh, store, config, defaultBranch: "main", driver: "claude-code", now: new Date(t0.getTime() + 90 * 60_000) })).resumed).toEqual([]);
      expect((await resumePausedItems({ gh, store, config, defaultBranch: "main", driver: "claude-code", now: new Date(t0.getTime() + 121 * 60_000) })).resumed).toEqual([item.id]);
    } finally {
      await server.stop();
    }
  }, 45_000);

  it("Scenario 15: work built on an open pull request opens against that branch, says so, and shows GitHub's own counts", async () => {
    const server = new MockGitHubServer();
    await server.start();
    const caseDir = mkdtempSync(join(root, "s15-"));
    try {
      const { repoDir, bareDir } = createFixtureRepo(caseDir);
      const gh = new LocalHttpGitHub(server.url);
      const store = new FactoryStore(gh);
      // An earlier request left a branch with its own change and an open pull request that has not merged.
      execFileSync("git", ["checkout", "-b", "factory/product_work/earlier"], { cwd: repoDir, stdio: "ignore" });
      writeFileSync(join(repoDir, "src", "earlier.js"), "export const earlier = 1;\n", "utf8");
      execFileSync("git", ["add", "-A"], { cwd: repoDir, stdio: "ignore" });
      execFileSync("git", ["commit", "-m", "earlier work"], { cwd: repoDir, stdio: "ignore" });
      execFileSync("git", ["push", "-u", "origin", "factory/product_work/earlier"], { cwd: repoDir, stdio: "ignore" });
      server.pulls.set(5, { number: 5, title: "Earlier", body: "", head: { ref: "factory/product_work/earlier" }, base: { ref: "main" }, draft: false, state: "open", merged: false });
      // The follow-up starts from that branch (the run's checkout is on it).
      const item = newItem({ title: "Follow-up" });
      await store.saveWorkAndRun(item);
      setStubMode({ mode: "happy", prTitle: "Follow-up" });
      const run = await runWorkSupervisor({ gh, repoDir, workItemId: item.id, mode: "standard" });
      expect(run.outcome).toBe("passed");
      const pr = server.pulls.get(run.pr!)!;
      expect(pr.base.ref).toBe("factory/product_work/earlier");
      expect(pr.body).toContain("This builds on #5 and will move to main when #5 merges.");
      // Only its own change is counted: the earlier pull request's file is not.
      expect(pr.body).toMatch(/1 file \(`\+1` \/ `-1`\)/);
      expect((await store.readState()).open_items.find((i) => i.id === item.id)?.stacked_on).toEqual({ pr: 5, branch: "factory/product_work/earlier" });
      // Never merged into the branch below by itself, and that branch is never deleted by the factory.
      expect(server.pulls.get(run.pr!)?.merged).toBe(false);
      expect(execFileSync("git", ["branch", "-a"], { cwd: bareDir, encoding: "utf8" })).toContain("factory/product_work/earlier");
    } finally {
      await server.stop();
    }
  }, 90_000);

  it("Scenario 16: when GitHub counts the change differently, the text shows GitHub's numbers", async () => {
    const server = new MockGitHubServer();
    await server.start();
    const caseDir = mkdtempSync(join(root, "s16-"));
    try {
      const { repoDir } = createFixtureRepo(caseDir);
      const gh = new LocalHttpGitHub(server.url);
      const store = new FactoryStore(gh);
      const item = newItem();
      await store.saveWorkAndRun(item);
      // Make GitHub report its own count as soon as the pull request exists.
      const realSend = gh.send.bind(gh);
      (gh as { send: typeof gh.send }).send = (async (method: "POST" | "PATCH" | "PUT" | "DELETE", path: string, body?: unknown) => {
        const out = await realSend(method, path, body);
        if (method === "POST" && /\/pulls$/.test(path)) Object.assign(server.pulls.get((out as { number: number }).number)!, { changed_files: 43, additions: 1874, deletions: 46 });
        return out;
      }) as typeof gh.send;
      setStubMode({ mode: "happy", prTitle: "Counts" });
      const run = await runWorkSupervisor({ gh, repoDir, workItemId: item.id, mode: "standard" });
      expect(run.outcome).toBe("passed");
      expect(server.pulls.get(run.pr!)?.body).toContain("43 files (`+1874` / `-46`)");
    } finally {
      await server.stop();
    }
  }, 60_000);
});
