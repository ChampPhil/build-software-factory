import { describe, it, expect } from "vitest";
import { readFileSync, readdirSync, existsSync } from "node:fs";
import { join } from "node:path";
import { agentCommands, capabilityGaps, credentialGaps, runtimeGaps, AGENT_BSF, STAGE_LINE, TALK_START } from "../src/lib/role-runtime.js";

/**
 * Every role's prompt asks only for what its container provides.
 *
 * The brainstorm role's prompt ran `bsf` and expanded `$WORK_ITEM`, neither of
 * which its container had, and nothing noticed until a person's first request
 * stopped at its first question.
 */

const REPO = join(__dirname, "..", "..");
const SOURCES = join(REPO, "templates", "workflows");
const LOCKS = join(REPO, "templates", "compiled");

const templates = readdirSync(SOURCES).filter((f) => f.endsWith(".md"));

describe("each role's prompt matches its runtime", () => {
  it.each(templates)("%s", (file) => {
    const text = readFileSync(join(SOURCES, file), "utf8");
    const lockPath = join(LOCKS, file.replace(/\.md$/, ".lock.yml"));
    const lock = existsSync(lockPath) ? readFileSync(lockPath, "utf8") : undefined;
    expect(runtimeGaps(text, lock)).toEqual([]);
  });

  it("finds commands in code blocks and inline code, not names in sentences", () => {
    const body = [
      "When `bsf setup submit` answers, stop.",
      "Run `.factory/bin/bsf spec check --file x`.",
      "```bash",
      'bsf brainstorm say "$WORK_ITEM" --issue 3',
      "```",
    ].join("\n");
    const found = agentCommands(body);
    expect(found.map((c) => `${c.bsf} ${c.subcommand}`)).toEqual(["bsf brainstorm", ".factory/bin/bsf spec"]);
    expect(found[0]!.variables).toEqual(["WORK_ITEM"]);
  });

  it("reports each way a prompt can outrun its container", () => {
    const template = [
      "---",
      "engine:",
      "  id: claude",
      "  env:",
      "    ANTHROPIC_API_KEY: x",
      "---",
      "```",
      'bsf brainstorm say "$WORK_ITEM"',
      "```",
    ].join("\n");
    const gaps = runtimeGaps(template).join("\n");
    expect(gaps).toMatch(/cannot run; use \/tmp\/gh-aw\/agent\/bsf\/bin\/bsf/);
    expect(gaps).toMatch(/\$WORK_ITEM, which engine.env does not pass/);
    expect(gaps).toMatch(/does not pass BSF_TALK_SOCKET/);
    expect(gaps).toMatch(/no pre-agent step starts the conversation service/);
    expect(gaps).toMatch(/no pre-agent step stages it/);

    const fixed = [
      "---",
      "engine:",
      "  env:",
      "    WORK_ITEM: x",
      "    BSF_TALK_SOCKET: /tmp/gh-aw/agent/bsf/talk.sock",
      "# bsf-needs: none",
      "tools:",
      "  github: false",
      "pre-agent-steps:",
      "  - run: |",
      `      ${STAGE_LINE}`,
      `  - run: ${TALK_START} --work-item-file /tmp/gh-aw/agent/bsf/work-item.json`,
      "---",
      "```",
      `${AGENT_BSF} brainstorm say "$WORK_ITEM"`,
      "```",
    ].join("\n");
    expect(runtimeGaps(fixed)).toEqual([]);
  });

  // AWF clears a token after the first process reads it, so one passed to the
  // agent reached Claude Code and never the `bsf` it ran: the brainstorm
  // conversation died after its first question on every installed factory.
  it("refuses any credential passed into the agent's container, apart from the engine's own key", () => {
    const fm = (lines: string[]) => ["engine:", "  env:", ...lines.map((l) => `    ${l}`)].join("\n");
    expect(credentialGaps(fm(["ANTHROPIC_API_KEY: ${{ secrets.ANTHROPIC_API_KEY }}"]))).toEqual([]);
    expect(credentialGaps(fm(['CLAUDE_CODE_MAX_OUTPUT_TOKENS: "32000"', "WORK_ITEM: x"]))).toEqual([]);
    expect(credentialGaps(fm(["GH_TOKEN: ${{ steps.talk-token.outputs.token }}"]))[0]).toMatch(/passes GH_TOKEN/);
    expect(credentialGaps(fm(["SOME_SETTING: ${{ secrets.ANYTHING }}"]))[0]).toMatch(/passes SOME_SETTING/);
    expect(credentialGaps(fm(["OPENAI_API_KEY: literal"]))[0]).toMatch(/passes OPENAI_API_KEY/);
  });

  // Triage installed browsers and started the app for every request: ten
  // minutes on a README typo, before 19 seconds of model work.
  it("gives a role exactly what it declares, and declares what its prompt uses", () => {
    const role = (needs: string, extra: string[], body = "Decide.") =>
      ["---", `# bsf-needs: ${needs}`, "tools:", "  github: false", ...extra, "---", body].join("\n");
    const app = ["pre-agent-steps:", "  - name: Start the sandbox", "    run: bsf sandbox start"];
    expect(capabilityGaps(role("none", []))).toEqual([]);
    expect(capabilityGaps(role("app", app))).toEqual([]);
    expect(capabilityGaps(role("none", app))[0]).toMatch(/provides app, which bsf-needs does not declare/);
    expect(capabilityGaps(role("app", []))[0]).toMatch(/declares app, which the frontmatter does not provide/);
    expect(capabilityGaps(role("none", [], "Open it with playwright-cli."))[0]).toMatch(/the prompt uses browser/);
    expect(capabilityGaps(role("browser", ["  playwright:"]))[0]).toMatch(/no line of the prompt uses/);
    expect(capabilityGaps(["---", "# bsf-needs: none", "tools:", "  bash: true", "---", "x"].join("\n"))[0]).toMatch(/provides github_mcp/);
    expect(capabilityGaps(["---", "tools:", "---", "x"].join("\n"))[0]).toMatch(/no `# bsf-needs:` line/);
  });
});
