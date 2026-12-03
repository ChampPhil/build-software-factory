import { describe, it, expect } from "vitest";
import { readFileSync, readdirSync, existsSync } from "node:fs";
import { join } from "node:path";
import { agentCommands, runtimeGaps, AGENT_BSF, STAGE_LINE } from "../src/lib/role-runtime.js";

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
    expect(gaps).toMatch(/does not pass GH_TOKEN/);
    expect(gaps).toMatch(/no pre-agent step stages it/);

    const fixed = [
      "---",
      "engine:",
      "  env:",
      "    WORK_ITEM: x",
      "    GH_TOKEN: y",
      "    GITHUB_REPOSITORY: z",
      "pre-agent-steps:",
      "  - run: |",
      `      ${STAGE_LINE}`,
      "---",
      "```",
      `${AGENT_BSF} brainstorm say "$WORK_ITEM"`,
      "```",
    ].join("\n");
    expect(runtimeGaps(fixed)).toEqual([]);
  });
});
