import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { encodeCursorProject } from "../src/commands/mine-stores.js";
import {
  AGENT_LABEL,
  HOOK_AGENTS,
  agentCommand,
  consentPath,
  detectAgents,
  folderKey,
  hasConsent,
  installAgent,
  installedAgents,
  isInside,
  messageFrom,
  readConsents,
  runHook,
  sayAgents,
  uninstallAgent,
  uninstallAll,
  withCursorHook,
  withHermesHook,
  withNestedHook,
  withoutCursorHook,
  withoutHermesHook,
  withoutNestedHook,
  type Consent,
  type HookAgent,
  type HookEnv,
} from "../src/commands/local-hook-agents.js";

/**
 * Layer 1: every adapter on its own, against a made-up home folder, so none of
 * this touches the settings of an agent the person really uses.
 */

const CORRECTION = "no, don't mock the database, use the real one";
const ORDINARY = "add a loading spinner to the export button";
const NOW = "2026-11-29T10:00:00Z";

/** A computer with a temporary home, nothing on PATH unless the test says so. */
function computer(opts: { platform?: NodeJS.Platform; path?: readonly string[] } = {}): { env: HookEnv; home: string; repo: string } {
  const home = mkdtempSync(join(tmpdir(), "bsf-home-"));
  const repo = mkdtempSync(join(tmpdir(), "bsf-repo-"));
  const env: HookEnv = {
    home,
    platform: opts.platform ?? "linux",
    exists: existsSync,
    onPath: (c) => (opts.path ?? []).includes(c),
    hermesHome: join(home, ".hermes"),
    piHome: join(home, ".pi", "agent"),
    kiloHome: join(home, ".config", "kilo"),
    codexHome: join(home, ".codex"),
  };
  return { env, home, repo };
}

const read = (p: string): string => readFileSync(p, "utf8");
const put = (p: string, text: string): void => {
  mkdirSync(join(p, ".."), { recursive: true });
  writeFileSync(p, text);
};

const yes = (agent: HookAgent, repoPath: string): Consent => ({ agent, repo: "o/r", repoPath, at: NOW });

describe("which agents this computer has", () => {
  it("finds none on an empty computer", () => {
    const { env, repo } = computer();
    expect(detectAgents(env, repo)).toEqual([]);
  });

  it("finds an agent by its settings folder", () => {
    const { env, home, repo } = computer();
    mkdirSync(join(home, ".claude"), { recursive: true });
    mkdirSync(join(home, ".cursor"), { recursive: true });
    mkdirSync(env.piHome, { recursive: true });
    mkdirSync(env.kiloHome, { recursive: true });
    mkdirSync(env.hermesHome, { recursive: true });
    mkdirSync(join(home, ".codex"), { recursive: true });
    mkdirSync(join(home, ".gemini"), { recursive: true });
    expect(detectAgents(env, repo)).toEqual([...HOOK_AGENTS]);
  });

  it("finds an agent that is installed but has never been opened, by its command", () => {
    const { env, repo } = computer({ path: ["pi", "kilocode", "hermes", "codex", "gemini"] });
    expect(detectAgents(env, repo)).toEqual(["pi", "kilo-code", "hermes-agent", "codex", "gemini-cli"]);
  });

  it("counts an agent folder inside the checkout", () => {
    const { env, repo } = computer();
    mkdirSync(join(repo, ".cursor"), { recursive: true });
    expect(detectAgents(env, repo)).toEqual(["cursor"]);
  });

  it("says the agents aloud the way the question does", () => {
    expect(sayAgents(["claude-code"])).toBe("Claude Code");
    expect(sayAgents(["claude-code", "cursor"])).toBe("Claude Code and Cursor");
    expect(sayAgents(["claude-code", "cursor", "pi"])).toBe("Claude Code, Cursor and Pi");
    expect(Object.keys(AGENT_LABEL).sort()).toEqual([...HOOK_AGENTS].sort());
  });
});

describe("folders", () => {
  it("compares across separators and, on Windows, case", () => {
    expect(folderKey("C:\\Users\\Me\\Repo\\", "win32")).toBe("c:/users/me/repo");
    expect(isInside("C:\\Users\\Me\\Repo", "c:/users/me/repo/src", "win32")).toBe(true);
    expect(isInside("/a/b", "/a/bc", "linux")).toBe(false);
    expect(isInside("/a/b", "/a/b/c", "linux")).toBe(true);
    expect(isInside("/a/B", "/a/b/c", "linux")).toBe(false);
  });
});

describe("what each agent sends, as one message", () => {
  it("reads Claude Code, and Pi and Kilo Code which arrive the same way", () => {
    for (const agent of ["claude-code", "pi", "kilo-code"] as const) {
      const m = messageFrom(agent, JSON.stringify({ session_id: "s", prompt: CORRECTION, cwd: "/work/r" }));
      expect(m?.input.prompt).toBe(CORRECTION);
      expect(m?.dirs).toEqual(["/work/r"]);
    }
  });

  it("reads Cursor's workspace folders and ignores its attachments", () => {
    const m = messageFrom(
      "cursor",
      JSON.stringify({
        conversation_id: "c1",
        generation_id: "g1",
        prompt: CORRECTION,
        attachments: [{ type: "file", file_path: "/work/r/src/a.ts" }],
        hook_event_name: "beforeSubmitPrompt",
        workspace_roots: ["/work/r"],
      }),
    );
    expect(m?.input.prompt).toBe(CORRECTION);
    expect(m?.dirs).toEqual(["/work/r"]);
    expect(m?.input.session_id).toBe("c1");
  });

  it("reads a Hermes message typed at its terminal", () => {
    const m = messageFrom(
      "hermes-agent",
      JSON.stringify({ hook_event_name: "pre_llm_call", cwd: "/work/r", session_id: "h1", extra: { user_message: CORRECTION, platform: "cli" } }),
    );
    expect(m?.input.prompt).toBe(CORRECTION);
    expect(m?.dirs).toEqual(["/work/r"]);
  });

  it("ignores a Hermes message that came from Telegram: it is someone else's conversation", () => {
    const m = messageFrom(
      "hermes-agent",
      JSON.stringify({ hook_event_name: "pre_llm_call", cwd: "/work/r", extra: { user_message: CORRECTION, platform: "telegram" } }),
    );
    expect(m).toBeNull();
  });

  it("ignores empty, malformed and wrongly shaped input", () => {
    for (const agent of HOOK_AGENTS) {
      expect(messageFrom(agent, "")).toBeNull();
      expect(messageFrom(agent, "not json")).toBeNull();
      expect(messageFrom(agent, "[]")).toBeNull();
      expect(messageFrom(agent, JSON.stringify({ prompt: 5, extra: { user_message: 5 } }))).toBeNull();
      expect(messageFrom(agent, JSON.stringify({ prompt: "" }))).toBeNull();
    }
  });
});

/** A payload recorded from a real agent. */
const recorded = (name: string): string => readFileSync(join(fileURLToPath(new URL(".", import.meta.url)), "fixtures", "hook-payloads", name), "utf8");

describe("what the real agents sent, recorded on Windows", () => {
  it("Cursor writes a Windows folder with a slash before the drive, and that still matches the checkout", () => {
    const repoPath = "C:\\Users\\me\\AppData\\Local\\Temp\\bsf-live\\repo";
    const run = runHook({
      agent: "cursor",
      stdin: recorded("cursor-windows.recorded.json"),
      repoPath,
      consents: [{ agent: "cursor", repo: "o/r", repoPath, at: NOW }],
      who: "p",
      now: NOW,
      platform: "win32",
    });
    expect(run.stdout).toBe('{"continue":true}');
    expect(run.capture.send).toBe(true);
  });

  it("Claude Code gives the working folder as cwd and the message as prompt", () => {
    const m = messageFrom("claude-code", recorded("claude-code-windows.recorded.json"));
    expect(m?.input.prompt).toContain("don't mock the database");
    expect(m?.dirs).toEqual(["C:\\Users\\me\\AppData\\Local\\Temp\\bsf-live\\repo"]);
  });
});

it("reads the exact consenting Cursor session for context", () => {
  const home = mkdtempSync(join(tmpdir(), "bsf-cursor-hook-"));
  const repoPath = join(home, "checkout");
  const folder = join(home, ".cursor", "projects", encodeCursorProject(repoPath), "agent-transcripts");
  mkdirSync(folder, { recursive: true });
  writeFileSync(join(folder, "active.jsonl"), JSON.stringify({ role: "assistant", message: { content: "I mocked the database client." } }));
  writeFileSync(join(folder, "other.jsonl"), JSON.stringify({ role: "assistant", message: { content: "This is an unrelated conversation." } }));
  const run = runHook({ agent: "cursor", stdin: JSON.stringify({ prompt: CORRECTION, workspace_roots: [repoPath], conversation_id: "active" }),
    repoPath, consents: [{ agent: "cursor", repoPath, repo: "o/r", at: NOW }], who: "p", now: NOW, historyRoots: { home } });
  expect(run.priorTurn).toBe("I mocked the database client.");
});

describe("what the engine does with a message", () => {
  const send = (agent: HookAgent, over: Record<string, unknown>, repoPath: string, consents: readonly Consent[]) =>
    runHook({
      agent,
      stdin: JSON.stringify(over),
      repoPath,
      consents,
      who: "p",
      now: NOW,
      platform: "linux",
    });

  it("sends a correction from each agent in a folder the person said yes to", () => {
    const repo = "/work/r";
    const payloads: Record<HookAgent, Record<string, unknown>> = {
      "claude-code": { prompt: CORRECTION, cwd: repo },
      cursor: { prompt: CORRECTION, workspace_roots: [repo] },
      pi: { prompt: CORRECTION, cwd: repo },
      "kilo-code": { prompt: CORRECTION, cwd: `${repo}/sub` },
      "hermes-agent": { cwd: repo, extra: { user_message: CORRECTION, platform: "cli" } },
      codex: { prompt: CORRECTION, cwd: repo, session_id: "s", hook_event_name: "UserPromptSubmit" },
      "gemini-cli": { prompt: CORRECTION, cwd: repo, session_id: "s", hook_event_name: "BeforeAgent" },
    };
    for (const agent of HOOK_AGENTS) {
      const run = send(agent, payloads[agent], repo, [yes(agent, repo)]);
      expect(run.capture.send, agent).toBe(true);
      expect(run.capture.record?.text, agent).toContain("don't mock the database");
    }
  });

  it("sends nothing for an ordinary request", () => {
    for (const agent of HOOK_AGENTS) {
      const run = send(agent, { prompt: ORDINARY, cwd: "/work/r", workspace_roots: ["/work/r"], extra: { user_message: ORDINARY, platform: "cli" } }, "/work/r", [yes(agent, "/work/r")]);
      expect(run.capture.send, agent).toBe(false);
    }
  });

  it("does nothing in a folder the person did not say yes to", () => {
    for (const agent of HOOK_AGENTS.filter((a) => a !== "claude-code")) {
      const run = send(agent, { prompt: CORRECTION, cwd: "/work/other", workspace_roots: ["/work/other"], extra: { user_message: CORRECTION, platform: "cli" } }, "/work/r", [yes(agent, "/work/r")]);
      expect(run.capture.send, agent).toBe(false);
    }
  });

  it("does nothing when the yes is for a different agent", () => {
    const run = send("pi", { prompt: CORRECTION, cwd: "/work/r" }, "/work/r", [yes("cursor", "/work/r")]);
    expect(run.capture.send).toBe(false);
  });

  it("prints nothing for any agent but Cursor ({continue:true}) and Gemini CLI ({}), even when it ignores the message", () => {
    for (const agent of HOOK_AGENTS) {
      const want = agent === "cursor" ? '{"continue":true}' : agent === "gemini-cli" ? "{}" : "";
      expect(send(agent, { prompt: CORRECTION, cwd: "/work/r", workspace_roots: ["/work/r"] }, "/work/r", [yes(agent, "/work/r")]).stdout).toBe(want);
      expect(runHook({ agent, stdin: "garbage", consents: [], who: "p", now: NOW }).stdout).toBe(want);
    }
  });

  it("redacts a secret in the correction before anything leaves", () => {
    const run = send("cursor", { prompt: `${CORRECTION}. key sk-ant-api03-abcdefghijklmnopqrstuvwxyz`, workspace_roots: ["/work/r"] }, "/work/r", [yes("cursor", "/work/r")]);
    expect(run.capture.send).toBe(true);
    expect(run.capture.record?.text).not.toContain("sk-ant");
  });

  it("reads the agent's own last turn from Claude Code's transcript, redacted, when there is one to read", () => {
    const dir = mkdtempSync(join(tmpdir(), "bsf-prior-turn-"));
    const file = join(dir, "t.jsonl");
    writeFileSync(
      file,
      [
        JSON.stringify({ type: "assistant", message: { role: "assistant", content: [{ type: "text", text: "I'll mock the database client. key sk-ant-api03-abcdefghijklmnopqrstuvwxyz" }] } }),
      ].join("\n"),
    );
    const run = send("claude-code", { prompt: CORRECTION, cwd: "/work/r", transcript_path: file }, "/work/r", []);
    expect(run.capture.send).toBe(true);
    expect(run.priorTurn).toContain("I'll mock the database client");
    expect(run.priorTurn).not.toContain("sk-ant");
  });

  it("has no prior turn for an agent that gives the hook no transcript to read", () => {
    const run = send("cursor", { prompt: CORRECTION, workspace_roots: ["/work/r"] }, "/work/r", [yes("cursor", "/work/r")]);
    expect(run.capture.send).toBe(true);
    expect(run.priorTurn).toBeUndefined();
  });
});

describe("Cursor's hooks.json", () => {
  const cmd = agentCommand("cursor", "o/r", "/work/r", "linux");

  it("adds one entry, keeps everything else, and restores the file", () => {
    const existing = { version: 1, hooks: { beforeSubmitPrompt: [{ command: "./theirs.sh" }], stop: [{ command: "./stop.sh" }] } };
    const on = withCursorHook(existing, cmd, "/work/r", "linux")!;
    expect((on["hooks"] as { beforeSubmitPrompt: unknown[] }).beforeSubmitPrompt).toHaveLength(2);
    expect(withCursorHook(on, cmd, "/work/r", "linux")).toBeNull();
    expect(withoutCursorHook(on, "/work/r", "linux")).toEqual(existing);
  });

  it("keeps a second checkout's entry when one is taken out", () => {
    const other = agentCommand("cursor", "o/s", "/work/s", "linux");
    const both = withCursorHook(withCursorHook({}, cmd, "/work/r", "linux"), other, "/work/s", "linux")!;
    const one = withoutCursorHook(both, "/work/r", "linux")!;
    expect(JSON.stringify(one)).toContain("/work/s");
    expect(JSON.stringify(one)).not.toContain("/work/r");
  });

  it("leaves a file with nothing of ours alone", () => {
    expect(withoutCursorHook({ version: 1, hooks: { stop: [] } }, "/work/r", "linux")).toBeNull();
    expect(withoutCursorHook(null, "/work/r", "linux")).toBeNull();
  });
});

describe("Hermes' config.yaml", () => {
  const cmd = agentCommand("hermes-agent", "o/r", "/work/r", "linux");
  const original = ["# my hermes", "model: some-model", "", "hooks_auto_accept: false", ""].join("\n");

  it("adds the hook, keeps comments and other keys, and gets back to the same bytes", () => {
    const on = withHermesHook(original, cmd, "/work/r", "linux")!;
    expect(on).toContain("# my hermes");
    expect(on).toContain("pre_llm_call");
    expect(on).toContain("--agent hermes-agent");
    expect(withHermesHook(on, cmd, "/work/r", "linux")).toBeNull();
    expect(withoutHermesHook(on, "/work/r", "linux")).toBe(original);
  });

  it("keeps the person's own hooks next to ours", () => {
    const theirs = ["hooks:", "  pre_llm_call:", "    - command: ~/.hermes/agent-hooks/context.sh", "  post_tool_call:", "    - command: ~/.hermes/agent-hooks/fmt.sh", ""].join("\n");
    const on = withHermesHook(theirs, cmd, "/work/r", "linux")!;
    expect(on).toContain("context.sh");
    expect(on).toContain("--agent hermes-agent");
    expect(withoutHermesHook(on, "/work/r", "linux")).toBe(theirs);
  });

  it("works on an empty file", () => {
    const on = withHermesHook("", cmd, "/work/r", "linux")!;
    expect(on).toContain("pre_llm_call");
    expect(withoutHermesHook(on, "/work/r", "linux")?.trim()).toBe("");
  });

  it("refuses a file it cannot read as YAML or a hooks key that is not a map", () => {
    expect(() => withHermesHook("a: [", cmd, "/work/r", "linux")).toThrow();
    expect(() => withHermesHook("hooks: 5\n", cmd, "/work/r", "linux")).toThrow();
  });
});

describe("installing and removing, per agent, against a made-up home", () => {
  const staged = (repo: string): string[] => {
    execFileSync("git", ["add", "-A"], { cwd: repo });
    return execFileSync("git", ["diff", "--cached", "--name-only"], { cwd: repo }).toString().split("\n").filter((l) => l !== "");
  };

  it("keeps the hook out of the team's commits when the repository tracks the settings file", () => {
    const { env, repo } = computer();
    const file = join(repo, ".claude", "settings.local.json");
    put(file, "{}\n");
    execFileSync("git", ["init", "-q"], { cwd: repo });
    execFileSync("git", ["add", "-A"], { cwd: repo });
    execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "-m", "x"], { cwd: repo });
    const on = installAgent("claude-code", { env, repo: "o/r", repoPath: repo, at: NOW });
    expect(on.changed).toBe(true);
    expect(readFileSync(file, "utf8")).toContain("local-hook");
    expect(staged(repo)).toEqual([]);
    expect(on.note).toContain("yours alone");
    // Turning it off gives git the file back.
    uninstallAgent("claude-code", { env, repoPath: repo });
    put(file, '{"theme":"x"}\n');
    expect(staged(repo)).toEqual([".claude/settings.local.json"]);
  });

  it("keeps the hook out of the team's commits when nothing tracks the file, without touching any committed file", () => {
    const { env, repo } = computer();
    execFileSync("git", ["init", "-q"], { cwd: repo });
    installAgent("claude-code", { env, repo: "o/r", repoPath: repo, at: NOW });
    expect(staged(repo)).toEqual([]);
    expect(existsSync(join(repo, ".gitignore"))).toBe(false);
    expect(readFileSync(join(repo, ".git", "info", "exclude"), "utf8")).toContain("/.claude/settings.local.json");
    // Running it again adds nothing, and turning it off removes what was added.
    installAgent("claude-code", { env, repo: "o/r", repoPath: repo, at: NOW });
    expect(readFileSync(join(repo, ".git", "info", "exclude"), "utf8").match(/settings\.local\.json/g)).toHaveLength(1);
    uninstallAgent("claude-code", { env, repoPath: repo });
    expect(readFileSync(join(repo, ".git", "info", "exclude"), "utf8")).not.toContain("settings.local.json");
  });

  it("says the file is yours alone when the folder is not a git checkout", () => {
    const { env, repo } = computer();
    expect(installAgent("claude-code", { env, repo: "o/r", repoPath: repo, at: NOW }).note).toContain("yours alone");
  });

  it("turns each agent on and off, leaving its settings as they were", () => {
    for (const agent of HOOK_AGENTS) {
      const { env, home, repo } = computer();
      const before: Record<string, string> = {};
      // Settings the person already has, which must survive both ways.
      const files: Record<HookAgent, [string, string]> = {
        "claude-code": [join(repo, ".claude", "settings.local.json"), `${JSON.stringify({ permissions: { allow: ["Bash(ls)"] } }, null, 2)}\n`],
        cursor: [join(home, ".cursor", "hooks.json"), `${JSON.stringify({ version: 1, hooks: { stop: [{ command: "./stop.sh" }] } }, null, 2)}\n`],
        "hermes-agent": [join(env.hermesHome, "config.yaml"), "# mine\nmodel: x\n"],
        pi: [join(env.piHome, "extensions", "theirs.js"), "export default function () {}\n"],
        "kilo-code": [join(env.kiloHome, "plugin", "theirs.js"), "export default {}\n"],
        codex: [join(home, ".codex", "hooks.json"), `${JSON.stringify({ Stop: [{ hooks: [{ type: "command", command: "./stop.sh" }] }] }, null, 2)}\n`],
        "gemini-cli": [join(home, ".gemini", "settings.json"), `${JSON.stringify({ theme: "dark", hooks: { AfterAgent: [{ hooks: [{ type: "command", command: "./a.sh" }] }] } }, null, 2)}\n`],
      };
      const [file, text] = files[agent];
      put(file, text);
      before[file] = text;

      const on = installAgent(agent, { env, repo: "o/r", repoPath: repo, at: NOW });
      expect(on.changed, agent).toBe(true);
      expect(existsSync(on.where), `${agent} wrote ${on.where}`).toBe(true);
      // Running it again changes nothing.
      expect(installAgent(agent, { env, repo: "o/r", repoPath: repo, at: NOW }).changed, agent).toBe(false);
      expect(installedAgents(env, repo)).toContain(agent);

      const off = uninstallAgent(agent, { env, repoPath: repo });
      expect(off.changed, agent).toBe(true);
      expect(read(file), `${agent}: the person's own file`).toBe(text);
      expect(installedAgents(env, repo)).not.toContain(agent);
      expect(readConsents(consentPath(home))).toEqual([]);
      expect(uninstallAgent(agent, { env, repoPath: repo }).changed, agent).toBe(false);
    }
  });

  it("removes a file that only ours created", () => {
    const { env, home, repo } = computer();
    for (const agent of ["cursor", "pi", "kilo-code"] as const) {
      const on = installAgent(agent, { env, repo: "o/r", repoPath: repo, at: NOW });
      expect(existsSync(on.where), agent).toBe(true);
      uninstallAgent(agent, { env, repoPath: repo });
      expect(existsSync(on.where), `${agent} should not leave ${on.where}`).toBe(false);
    }
    expect(existsSync(consentPath(home))).toBe(false);
  });

  it("records a yes only for the agents that need one", () => {
    const { env, home, repo } = computer();
    installAgent("claude-code", { env, repo: "o/r", repoPath: repo, at: NOW });
    expect(readConsents(consentPath(home))).toEqual([]);
    installAgent("pi", { env, repo: "o/r", repoPath: repo, at: NOW });
    expect(hasConsent(readConsents(consentPath(home)), "pi", join(repo, "src"), "linux")).toBe(true);
    expect(hasConsent(readConsents(consentPath(home)), "cursor", repo, "linux")).toBe(false);
  });

  it("keeps the shared Pi extension while another checkout still uses it", () => {
    const { env, repo } = computer();
    const other = mkdtempSync(join(tmpdir(), "bsf-repo-"));
    const a = installAgent("pi", { env, repo: "o/r", repoPath: repo, at: NOW });
    installAgent("pi", { env, repo: "o/s", repoPath: other, at: NOW });
    uninstallAgent("pi", { env, repoPath: repo });
    expect(existsSync(a.where)).toBe(true);
    uninstallAgent("pi", { env, repoPath: other });
    expect(existsSync(a.where)).toBe(false);
  });

  it("leaves a settings file it cannot read exactly as it is, and says so", () => {
    const { env, home, repo } = computer();
    const broken = "{ this is not json";
    put(join(repo, ".claude", "settings.local.json"), broken);
    put(join(home, ".cursor", "hooks.json"), broken);
    put(join(env.hermesHome, "config.yaml"), "a: [");
    for (const agent of ["claude-code", "cursor", "hermes-agent"] as const) {
      const r = installAgent(agent, { env, repo: "o/r", repoPath: repo, at: NOW });
      expect(r.changed, agent).toBe(false);
      expect(r.note, agent).toMatch(/left alone/);
      const u = uninstallAgent(agent, { env, repoPath: repo });
      expect(u.changed, agent).toBe(false);
    }
    expect(read(join(repo, ".claude", "settings.local.json"))).toBe(broken);
    expect(read(join(home, ".cursor", "hooks.json"))).toBe(broken);
    expect(read(join(env.hermesHome, "config.yaml"))).toBe("a: [");
  });

  it("turns everything off in one go", () => {
    const { env, repo } = computer();
    for (const agent of HOOK_AGENTS) installAgent(agent, { env, repo: "o/r", repoPath: repo, at: NOW });
    expect(installedAgents(env, repo)).toEqual([...HOOK_AGENTS]);
    const done = uninstallAll(env, repo);
    expect(done.filter((r) => r.changed).map((r) => r.agent)).toEqual([...HOOK_AGENTS]);
    expect(installedAgents(env, repo)).toEqual([]);
  });
});

describe("the commands written into agents' settings", () => {
  it("quote the folder so a space in its name works, and name the checkout so other folders are ignored", () => {
    const c = agentCommand("cursor", "o/r", "/My Work/r", "linux");
    expect(c).toBe('"/My Work/r/.factory/bin/bsf" local-hook --agent cursor --repo o/r --repo-path "/My Work/r"');
  });

  it("start the .cmd launcher through cmd on Windows", () => {
    const c = agentCommand("cursor", "o/r", "C:\\Work\\r", "win32");
    expect(c.startsWith("cmd /d /c ")).toBe(true);
    expect(c).toContain("bsf.cmd");
    expect(c).toContain("--agent cursor");
  });

  it("give Hermes a command it can split like a POSIX shell: forward slashes, no cmd", () => {
    const c = agentCommand("hermes-agent", "o/r", "C:\\Work\\r", "win32");
    expect(c).toBe('"C:/Work/r/.factory/bin/bsf.cmd" local-hook --agent hermes-agent --repo o/r --repo-path "C:/Work/r"');
  });
});

describe("what is saved the moment a message is sent", () => {
  it("hands back every message exactly as typed, for every agent, correction or not", () => {
    const repo = "/work/r";
    for (const agent of HOOK_AGENTS) {
      const run = runHook({
        agent,
        stdin: JSON.stringify({ prompt: ORDINARY, cwd: repo, session_id: "s1", workspace_roots: [repo], extra: { user_message: ORDINARY, platform: "cli" } }),
        repoPath: repo,
        consents: [yes(agent, repo)],
        who: "p",
        now: NOW,
        platform: "linux",
      });
      expect(run.capture.send, agent).toBe(false);
      expect(run.said, agent).toEqual({ at: NOW, agent, session: "s1", folder: repo, text: ORDINARY });
    }
  });

  it("saves nothing in a folder the person did not turn it on for", () => {
    const run = runHook({ agent: "pi", stdin: JSON.stringify({ prompt: ORDINARY, cwd: "/work/other" }), repoPath: "/work/r", consents: [yes("pi", "/work/r")], who: "p", now: NOW, platform: "linux" });
    expect(run.said).toBeUndefined();
  });
});

describe("Codex and Gemini CLI settings", () => {
  it("adds one entry at the right place and takes only that entry out", () => {
    const cmd = agentCommand("codex", "o/r", "/work/r", "linux");
    const codex = { Stop: [{ hooks: [{ type: "command", command: "./stop.sh" }] }] };
    const on = withNestedHook(codex, null, "UserPromptSubmit", cmd, "/work/r", "linux")!;
    expect((on["UserPromptSubmit"] as { hooks: { type: string }[] }[])[0]?.hooks[0]?.type).toBe("command");
    expect(withNestedHook(on, null, "UserPromptSubmit", cmd, "/work/r", "linux")).toBeNull();
    expect(withoutNestedHook(on, null, "UserPromptSubmit", "/work/r", "linux")).toEqual(codex);

    const gemini = { theme: "dark" };
    const g = withNestedHook(gemini, "hooks", "BeforeAgent", cmd, "/work/r", "linux")!;
    expect((g["hooks"] as Record<string, unknown>)["BeforeAgent"]).toHaveLength(1);
    expect(withoutNestedHook(g, "hooks", "BeforeAgent", "/work/r", "linux")).toEqual(gemini);
  });

  it("tells the person to trust the Codex hook", () => {
    const { env, repo } = computer();
    expect(installAgent("codex", { env, repo: "o/r", repoPath: repo, at: NOW }).note).toContain("/hooks");
  });
});
