import { describe, expect, it } from "vitest";
import {
  buildPresenterUserMessage,
  isGenericScheduledTitle,
  parsePresenterResponse,
  runPrPresenter,
} from "../src/work/pr-presenter.js";

describe("pr-presenter", () => {
  it("detects generic scheduled titles without touching user-authored titles", () => {
    expect(isGenericScheduledTitle("Scheduled codebase tidy")).toBe(true);
    expect(isGenericScheduledTitle("Scheduled hardening guardrail pass")).toBe(true);
    expect(isGenericScheduledTitle("Add waitlist signup cap")).toBe(false);
  });

  it("extracts jsx-artifact blocks into Dashboard links and parses <pr_meta>", () => {
    const raw = [
      "> [!TIP]",
      "> Duplicate banner that should be stripped",
      "",
      "Adds a clean signup waitlist.",
      "",
      '```jsx-artifact title="Waitlist State Explorer"',
      "export default function App() { return <div>Interactive</div>; }",
      "```",
      "",
      "<pr_meta>",
      '{"suggested_title":"Fix blank Instagram DM sender fallback","revision_note":"Fixed edge case on empty handle."}',
      "</pr_meta>",
    ].join("\n");

    const parsed = parsePresenterResponse(raw, {
      runId: "run_01TEST",
      dashboardUrl: "https://buildsoftwarefactory.com",
      allowTitleOverride: true,
      updatingExistingPr: true,
    });

    expect(parsed).not.toBeNull();
    expect(parsed!.markdown).not.toContain("Duplicate banner");
    expect(parsed!.markdown).toContain("Adds a clean signup waitlist.");
    expect(parsed!.markdown).toContain("https://buildsoftwarefactory.com/runs/?id=run_01TEST&artifact=presenter-waitlist-state-explorer.jsx");
    expect(parsed!.suggestedTitle).toBe("Fix blank Instagram DM sender fallback");
    expect(parsed!.revisionNote).toBe("Fixed edge case on empty handle.");
    expect(parsed!.generatedJsx).toHaveLength(1);
    expect(parsed!.generatedMedia[0]?.kind).toBe("jsx");
    expect(parsed!.generatedMedia[0]?.role).toBe("presenter");
  });

  it("drops presenter output if it leaks a secret", () => {
    const parsed = parsePresenterResponse("Used key sk-ant-api03-1234567890abcdef1234567890abcdef", {
      runId: "run_02SEC",
      dashboardUrl: "https://buildsoftwarefactory.com",
      allowTitleOverride: false,
      updatingExistingPr: false,
    });
    expect(parsed).toBeNull();
  });

  it("builds XML-structured context and handles mocked Anthropic response cleanly", async () => {
    const msg = buildPresenterUserMessage({
      repoDir: process.cwd(),
      repo: "owner/app",
      runId: "run_03XML",
      title: "Scheduled codebase tidy",
      pipeline: "gardening",
      mode: "standard",
      outcome: "passed",
      updatingExistingPr: false,
      specMarkdown: "Tidy inbox fallback.",
      diffStatText: "compose.py | 4 ++--",
      diffExcerpt: "- fallback\n+ New Instagram DM",
      gates: { static: "pass", formal: "skip", prose: "skip", verifier: "pass" },
      attempts: [],
      artifacts: [],
      apiKey: "test-key",
      model: "claude-sonnet-4-5",
    });
    expect(msg).toContain("<run_meta");
    expect(msg).toContain('generic_scheduled_title="true"');
    expect(msg).toContain("<spec>");
    expect(msg).toContain("<diff_summary>");
    expect(msg).toContain("<proof_artifacts>");

    const mockFetch: typeof fetch = async () =>
      new Response(
        JSON.stringify({
          content: [
            {
              type: "text",
              text: 'Fixes empty Instagram DM fallback title.\n\n<pr_meta>{"suggested_title":"Fix empty Instagram DM fallback title","revision_note":null}</pr_meta>',
            },
          ],
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );

    const res = await runPrPresenter({
      repoDir: process.cwd(),
      repo: "owner/app",
      runId: "run_03XML",
      title: "Scheduled codebase tidy",
      pipeline: "gardening",
      mode: "standard",
      outcome: "passed",
      updatingExistingPr: false,
      specMarkdown: "Tidy inbox fallback.",
      diffStatText: "compose.py | 4 ++--",
      diffExcerpt: "- fallback\n+ New Instagram DM",
      gates: { static: "pass", formal: "skip", prose: "skip", verifier: "pass" },
      attempts: [],
      artifacts: [],
      apiKey: "test-key",
      model: "claude-sonnet-4-5",
      fetchImpl: mockFetch,
    });

    expect(res).not.toBeNull();
    expect(res!.markdown).toBe("Fixes empty Instagram DM fallback title.");
    expect(res!.suggestedTitle).toBe("Fix empty Instagram DM fallback title");
  });
});
