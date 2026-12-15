import { describe, it, expect } from "vitest";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import YAML from "yaml";
import type { PolicyConfig } from "@bsf/shared";
import {
  classifyAttachment,
  collectChatArtifacts,
  parseChiefReply,
  validateDefinitionEdits,
} from "../src/chat/chief-of-staff.js";

const SAMPLE_POLICY: PolicyConfig = {
  schema: "policy/1",
  trust: { associations: ["OWNER"], accept_label: "factory:accept" },
  paths: {
    definition: [".factory/definition/**", ".factory/prompts/**", ".factory/sandbox.json"],
    guardrails: [".factory/guardrails/**"],
    protected: [".github/workflows/**", ".factory/bin/**"],
  },
  pipelines: {
    product_work: { may_change: ["code", "tests"] },
    gardening: { may_change: ["code", "tests"] },
    hardening: { may_change: ["guardrails:tighten", "tests"] },
    definition: { may_change: ["definition", "guardrails"] },
    conflict: { may_change: ["code", "tests"] },
  },
};

describe("Chief of Staff visual artifacts & direct definition edits", () => {
  it("classifies images, videos, documents, data, and code attachments", () => {
    expect(classifyAttachment("chart.png")).toMatchObject({ kind: "image", mime: "image/png" });
    expect(classifyAttachment("demo.mp4")).toMatchObject({ kind: "video", mime: "video/mp4" });
    expect(classifyAttachment("report.pdf")).toMatchObject({ kind: "document", mime: "application/pdf" });
    expect(classifyAttachment("metrics.csv")).toMatchObject({ kind: "data", mime: "text/csv" });
    expect(classifyAttachment("widget.jsx")).toMatchObject({ kind: "code", mime: "text/jsx" });
  });

  it("collects generated artifacts and blocks files containing secrets", () => {
    const dir = mkdtempSync(join(tmpdir(), "bsf-art-"));
    try {
      const artDir = join(dir, "artifacts");
      mkdirSync(artDir, { recursive: true });
      writeFileSync(join(artDir, "summary.md"), "# Summary\nAll good.", "utf8");
      writeFileSync(join(artDir, "leaked.txt"), "token=sk-ant-api03-1234567890abcdefghijklmno", "utf8");

      const res = collectChatArtifacts({
        outDir: dir,
        chatId: "chat_1234",
        turnId: "t_001",
        secrets: [],
      });
      expect(res.records).toHaveLength(1);
      expect(res.records[0]?.name).toBe("summary.md");
      expect(res.warnings.length).toBeGreaterThan(0);
      expect(res.warnings[0]).toMatch(/Blocked artifact leaked\.txt/i);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("parses edit_factory_definition actions cleanly", () => {
    const raw = [
      "I updated the monthly budget.",
      "```json",
      JSON.stringify({
        action: "edit_factory_definition",
        summary: "Raise monthly budget to $50",
        auto_apply: true,
        edits: [{ path: ".factory/definition/factory.yaml", content: "schema: factory/3\n" }],
        reply: "Updated monthly budget to $50.",
      }),
      "```",
    ].join("\n");
    const parsed = parseChiefReply(raw);
    expect(parsed.reply).toBe("Updated monthly budget to $50.");
    expect(parsed.definition_edit?.summary).toBe("Raise monthly budget to $50");
    expect(parsed.definition_edit?.edits).toHaveLength(1);
  });

  it("rejects app code, workflows, path traversal, and invalid schemas in direct definition edits", () => {
    const dir = mkdtempSync(join(tmpdir(), "bsf-def-"));
    try {
      const badApp = validateDefinitionEdits({
        repoDir: dir,
        policy: SAMPLE_POLICY,
        secrets: [],
        edits: [{ path: "src/app.ts", content: "export const x = 1;" }],
      });
      expect(badApp.ok).toBe(false);

      const badWorkflow = validateDefinitionEdits({
        repoDir: dir,
        policy: SAMPLE_POLICY,
        secrets: [],
        edits: [{ path: ".github/workflows/factory-chat.yml", content: "name: hacked" }],
      });
      expect(badWorkflow.ok).toBe(false);

      const badSchema = validateDefinitionEdits({
        repoDir: dir,
        policy: SAMPLE_POLICY,
        secrets: [],
        edits: [{ path: ".factory/definition/factory.yaml", content: "schema: factory/3\nbudget: nope\n" }],
      });
      expect(badSchema.ok).toBe(false);

      const validGuardrails = YAML.stringify({
        schema: "guardrails/2",
        guardrails: [
          {
            id: "no-todo",
            kind: "prose",
            status: "active",
            title: "No TODOs",
            why: "Keep code clean",
            paths: ["src/**"],
            rule: "Do not leave TODO comments.",
          },
        ],
      });
      const good = validateDefinitionEdits({
        repoDir: dir,
        policy: SAMPLE_POLICY,
        secrets: [],
        edits: [{ path: ".factory/guardrails/guardrails.yaml", content: validGuardrails }],
      });
      expect(good.ok).toBe(true);
      expect(good.resolvedEdits.some((e) => e.path === ".factory/guardrails/GUARDRAILS.md")).toBe(true);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
