import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, rmSync, unlinkSync, writeFileSync } from "node:fs";
import { createServer, request, type Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";

/**
 * How the brainstorm agent talks to GitHub without ever holding a token.
 *
 * The agent runs inside AWF, which preloads a one-shot token library: the
 * first process to read `GH_TOKEN` keeps it and every process it starts sees
 * it unset. Claude Code reads it first, so each `bsf brainstorm` the agent ran
 * had no token, and every conversation died after its first question.
 *
 * So the token never enters the container. `bsf talk serve` runs on the
 * runner, holds the token, and listens on a Unix socket under /tmp/gh-aw,
 * which AWF mounts into the container. Inside, `bsf brainstorm say|frame|
 * wait|close|reject` sends its arguments over the socket; the server checks
 * that they name this run's work item and issue, runs the same command on the
 * runner, and sends back what it printed. The agent can hold a conversation
 * on its own request and nothing else: no other command, item or issue.
 */

/** The conversation verbs the agent may run, and the flags each accepts. */
export const TALK_VERBS: Readonly<Record<string, readonly string[]>> = {
  say: ["issue", "text", "understood"],
  frame: ["issue", "file", "question"],
  wait: ["issue", "author", "idle", "poll"],
  close: ["understood"],
  reject: ["outcome", "reason", "duplicate-of"],
  // The person said stop in the conversation: "never mind", "already fixed".
  stop: ["why"],
};

/** Verbs that act on the issue, so their `--issue` must be this run's. */
const ON_ISSUE = new Set(["say", "frame", "wait"]);

/** The environment variable that tells `bsf brainstorm` to go through the server. */
export const TALK_SOCKET_ENV = "BSF_TALK_SOCKET";

/** Set on the server's own child, so it runs the command instead of forwarding it again. */
export const TALK_CHILD_ENV = "BSF_TALK_CHILD";

/** What the container sends: the command line after `bsf`, and the frame's content when there is one. */
export interface TalkRequest {
  readonly argv: readonly string[];
  readonly frame?: string;
}

export interface TalkReply {
  readonly code: number;
  readonly stdout: string;
  readonly stderr: string;
}

/** What a request may touch: one work item, and the issue it came from. */
export interface TalkScope {
  readonly workItem: string;
  readonly issue: number;
}

/** The same split the CLI makes: words until the first flag, then `--key value` pairs. */
function split(argv: readonly string[]): { readonly words: string[]; readonly flags: Map<string, string | true> } {
  const words: string[] = [];
  const flags = new Map<string, string | true>();
  let i = 0;
  for (; i < argv.length && !argv[i]!.startsWith("--"); i++) words.push(argv[i]!);
  for (; i < argv.length; i++) {
    const a = argv[i]!;
    if (!a.startsWith("--")) continue;
    const next = argv[i + 1];
    if (next !== undefined && !next.startsWith("--")) {
      flags.set(a.slice(2), next);
      i++;
    } else flags.set(a.slice(2), true);
  }
  return { words, flags };
}

/** Why a request is refused, or an empty list when it may run. */
export function talkProblems(req: TalkRequest, scope: TalkScope): readonly string[] {
  if (!Array.isArray(req.argv) || req.argv.some((a) => typeof a !== "string")) return ["the request is not a command line"];
  const { words, flags } = split(req.argv);
  const [cmd, verb, item, ...extra] = words;
  if (cmd !== "brainstorm" || verb === undefined || TALK_VERBS[verb] === undefined) {
    return [`only \`bsf brainstorm ${Object.keys(TALK_VERBS).join("|")}\` can be run here`];
  }
  const problems: string[] = [];
  if (item !== scope.workItem) problems.push(`this conversation is about ${scope.workItem}, not ${item ?? "nothing"}`);
  if (extra.length > 0) problems.push(`unexpected words: ${extra.join(" ")}`);
  const allowed = TALK_VERBS[verb];
  for (const key of flags.keys()) if (!allowed.includes(key)) problems.push(`\`bsf brainstorm ${verb}\` takes no --${key}`);
  if (ON_ISSUE.has(verb) && flags.get("issue") !== String(scope.issue)) {
    problems.push(`this conversation is on #${scope.issue}, not ${String(flags.get("issue") ?? "no issue")}`);
  }
  if (verb === "frame" && typeof req.frame !== "string") problems.push("a frame was named but its content was not sent");
  return problems;
}

/**
 * The issue a work item came from, or null when it was not an issue: from the
 * agent's copy (`bsf fetch-work-item`, `source.issue`) or the stored item
 * (`source.ref` "#N").
 */
export function issueOfWorkItem(
  item: { readonly source?: { readonly issue?: number | null; readonly ref?: string | null } | null } | null,
): number | null {
  const n = item?.source?.issue;
  if (typeof n === "number" && Number.isInteger(n) && n > 0) return n;
  const m = /^#(\d+)$/.exec(item?.source?.ref ?? "");
  return m === null ? null : Number(m[1]);
}

function readBody(req: import("node:http").IncomingMessage, limit: number): Promise<string> {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks: Buffer[] = [];
    req.on("data", (c: Buffer) => {
      size += c.length;
      if (size > limit) {
        reject(new Error("request too large"));
        req.destroy();
        return;
      }
      chunks.push(c);
    });
    req.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    req.on("error", reject);
  });
}

/**
 * Serve the conversation on `socket` until the process is stopped. `run`
 * performs one allowed command and is injected so tests need no GitHub.
 */
export function talkServer(opts: {
  readonly socket: string;
  readonly scope: TalkScope;
  readonly run: (argv: readonly string[]) => Promise<TalkReply>;
  readonly log?: (line: string) => void;
}): Promise<Server> {
  const log = opts.log ?? (() => undefined);
  const server = createServer((req, res) => {
    const reply = (status: number, body: TalkReply) => {
      res.writeHead(status, { "content-type": "application/json" });
      res.end(JSON.stringify(body));
    };
    if (req.method !== "POST" || req.url !== "/run") {
      reply(404, { code: 2, stdout: "", stderr: "bsf: the conversation service only runs brainstorm commands\n" });
      return;
    }
    void (async () => {
      let parsed: TalkRequest;
      try {
        parsed = JSON.parse(await readBody(req, 256 * 1024)) as TalkRequest;
      } catch (e) {
        reply(400, { code: 2, stdout: "", stderr: `bsf: unreadable request (${(e as Error).message})\n` });
        return;
      }
      const problems = talkProblems(parsed, opts.scope);
      if (problems.length > 0) {
        log(`refused: ${problems.join("; ")}`);
        reply(403, { code: 2, stdout: "", stderr: `bsf: ${problems.join("\n  ")}\n` });
        return;
      }
      // The frame is written here, on the runner, so the command reads exactly
      // what the agent sent and never a path the agent chose.
      let argv = [...parsed.argv];
      let dir: string | null = null;
      if (typeof parsed.frame === "string") {
        dir = mkdtempSync(join(tmpdir(), "bsf-talk-"));
        const file = join(dir, "frame.json");
        writeFileSync(file, parsed.frame);
        const at = argv.indexOf("--file");
        argv = at >= 0 ? [...argv.slice(0, at + 1), file, ...argv.slice(at + 2)] : [...argv, "--file", file];
      }
      log(`running: bsf ${argv.slice(0, 2).join(" ")}`);
      try {
        reply(200, await opts.run(argv));
      } catch (e) {
        reply(500, { code: 2, stdout: "", stderr: `bsf: ${(e as Error).message}\n` });
      } finally {
        if (dir !== null) rmSync(dir, { recursive: true, force: true });
      }
    })();
  });
  // A `wait` holds its request open for as long as nobody answers.
  server.requestTimeout = 0;
  server.headersTimeout = 0;
  server.timeout = 0;
  server.keepAliveTimeout = 0;
  if (existsSync(opts.socket)) unlinkSync(opts.socket);
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(opts.socket, () => resolve(server));
  });
}

/** Run one allowed command as a child of the server, which holds the token. */
export function runChild(script: string, env: NodeJS.ProcessEnv): (argv: readonly string[]) => Promise<TalkReply> {
  return (argv) =>
    new Promise((resolve) => {
      const child = spawn(process.execPath, [script, ...argv], {
        env: { ...env, [TALK_CHILD_ENV]: "1", [TALK_SOCKET_ENV]: "" },
        stdio: ["ignore", "pipe", "pipe"],
      });
      let stdout = "";
      let stderr = "";
      child.stdout.on("data", (d: Buffer) => (stdout += d.toString("utf8")));
      child.stderr.on("data", (d: Buffer) => (stderr += d.toString("utf8")));
      child.on("error", (e) => resolve({ code: 2, stdout, stderr: `${stderr}bsf: ${e.message}\n` }));
      child.on("close", (code) => resolve({ code: code ?? 2, stdout, stderr }));
    });
}

/** Send one command to the server and return what it printed. */
export function talkClient(socket: string, req: TalkRequest): Promise<TalkReply> {
  return new Promise((resolve, reject) => {
    const body = JSON.stringify(req);
    const r = request(
      { socketPath: socket, path: "/run", method: "POST", headers: { "content-type": "application/json", "content-length": Buffer.byteLength(body) } },
      (res) => {
        let text = "";
        res.on("data", (d: Buffer) => (text += d.toString("utf8")));
        res.on("end", () => {
          try {
            resolve(JSON.parse(text) as TalkReply);
          } catch {
            reject(new Error(`the conversation service answered ${res.statusCode ?? "?"} with something unreadable`));
          }
        });
      },
    );
    r.setTimeout(0);
    r.on("error", reject);
    r.end(body);
  });
}

/** How often the service checks the conversation's heartbeat. */
export const TALK_BEAT_EVERY_MS = 30_000;

/**
 * Keep the conversation's heartbeat fresh while the service runs.
 *
 * Intake treats a reply as part of a live conversation only while the
 * heartbeat is under 90 seconds old, and `wait` refreshed it only while
 * polling. While the agent wrote its next turn, which can take longer, the
 * conversation looked dead, and a reply in that gap put the item back in the
 * queue beside the run still talking. The service lives exactly as long as
 * the agent, so it keeps the beat for the whole step. It writes only when the
 * last beat is older than half the stale limit, and stops once the
 * conversation is closed.
 */
export function keepHeartbeat(opts: {
  readonly read: () => Promise<{ readonly closed_at?: string; readonly heartbeat_at?: string } | null>;
  readonly beat: (now: string) => Promise<void>;
  readonly staleMs: number;
  readonly now?: () => Date;
  readonly everyMs?: number;
  readonly log?: (line: string) => void;
}): { readonly tick: () => Promise<boolean>; readonly stop: () => void } {
  const now = opts.now ?? (() => new Date());
  let closed = false;
  const tick = async (): Promise<boolean> => {
    if (closed) return false;
    const doc = await opts.read().catch(() => null);
    // Nothing said yet: the first `say` starts the log, and a beat here would
    // make a conversation look open that never began.
    if (doc === null) return false;
    if (doc.closed_at !== undefined) {
      closed = true;
      return false;
    }
    const last = doc.heartbeat_at === undefined ? Number.NaN : Date.parse(doc.heartbeat_at);
    const t = now();
    if (Number.isFinite(last) && t.getTime() - last < opts.staleMs / 2) return false;
    await opts.beat(t.toISOString()).catch((e: unknown) => opts.log?.(`heartbeat not written: ${(e as Error).message}`));
    return true;
  };
  const timer = setInterval(() => void tick(), opts.everyMs ?? TALK_BEAT_EVERY_MS);
  timer.unref();
  return { tick, stop: () => clearInterval(timer) };
}
