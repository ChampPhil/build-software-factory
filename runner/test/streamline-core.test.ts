import { describe, expect, it } from "vitest";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { capCheckSummary, MAX_CHECK_SUMMARY_BYTES } from "../src/live/live-publisher.js";
import { parseChiefReply } from "../src/chat/chief-of-staff.js";
import { installLocalHook, readLocalConsents, uninstallLocalHook } from "../src/local/memex-sync.js";

const REPO_ROOT = resolve(import.meta.dirname, "../..");

describe("streamlined templates, live publisher, chief-of-staff, and universal memex local-hook", () => {
  it("ships exactly 4 workflows and 5 prompts with zero gh-aw or hardcoded web/CI assumptions", () => {
    const wfDir = join(REPO_ROOT, "templates", "workflows");
    const wfs = readdirSync(wfDir).sort();
    expect(wfs).toEqual(["factory-chat.yml", "factory-check.yml", "factory-schedule.yml", "factory-work.yml"]);

    const chatWf = readFileSync(join(wfDir, "factory-chat.yml"), "utf8");
    expect(chatWf).toContain("fast-event:");
    expect(chatWf).toContain("warm-daemon:");

    const workWf = readFileSync(join(wfDir, "factory-work.yml"), "utf8");
    expect(workWf).toContain("packages: write");
    expect(workWf).toContain("FACTORY_RUNS_ON");

    const checkWf = readFileSync(join(wfDir, "factory-check.yml"), "utf8");
    expect(checkWf).toContain("check_suite:");
    expect(checkWf).not.toContain('workflows: ["ci"]');

    const schedWf = readFileSync(join(wfDir, "factory-schedule.yml"), "utf8");
    expect(schedWf).toContain("FACTORY_REPOSITORY: __RUNNER_REPO__");

    const prompts = readdirSync(join(REPO_ROOT, "templates", "prompts")).sort();
    expect(prompts).toEqual(["builder.md", "chief-of-staff.md", "pr-presenter.md", "sandbox-repair.md", "verifier.md"]);
  });

  it("caps Check Run summaries safely below GitHub's 65,535-byte 422 ceiling", () => {
    const huge = "x".repeat(90_000);
    const capped = capCheckSummary(huge);
    expect(Buffer.byteLength(capped, "utf8")).toBeLessThanOrEqual(MAX_CHECK_SUMMARY_BYTES);
    expect(capped).toContain("view full output on the Dashboard");
  });

  it("parses Chief of Staff propose_spec, start_*, and steer_active_run actions", () => {
    const p1 = parseChiefReply('Here is a plan:\n```json\n{"action":"propose_spec","pipeline":"product_work","title":"Add waitlist","spec_markdown":"Build waitlist","candidates":2,"reply":"Ready when you are."}\n```');
    expect(p1.proposed_spec?.title).toBe("Add waitlist");
    expect(p1.proposed_spec?.candidates).toBe(2);

    const p2 = parseChiefReply('```json\n{"action":"start_gardening","title":"Tidy utils","spec_markdown":"Remove dead helpers","reply":"Starting tidy run."}\n```');
    expect(p2.launch?.pipeline).toBe("gardening");
  });

  it("installs and uninstalls universal memex git-hook without touching any coding agent config", () => {
    const home = mkdtempSync(join(tmpdir(), "bsf-home-"));
    const repo = mkdtempSync(join(tmpdir(), "bsf-repo-"));
    mkdirSync(join(repo, ".git", "hooks"), { recursive: true });
    try {
      expect(() => installLocalHook({ repo: "owner/pub", repoPath: repo, isPublic: true, home })).toThrow(/Refusing/);

      installLocalHook({ repo: "owner/priv", repoPath: repo, isPublic: false, withChecks: true, home });
      expect(readLocalConsents(home)).toHaveLength(1);
      expect(readFileSync(join(repo, ".git", "hooks", "post-commit"), "utf8")).toContain("local-hook --sync");
      expect(readFileSync(join(repo, ".git", "hooks", "pre-push"), "utf8")).toContain("check-local");
      expect(existsSync(join(repo, ".claude"))).toBe(false);

      uninstallLocalHook(repo, home);
      expect(readLocalConsents(home)).toHaveLength(0);
      expect(readFileSync(join(repo, ".git", "hooks", "post-commit"), "utf8")).not.toContain("local-hook --sync");
    } finally {
      rmSync(home, { recursive: true, force: true });
      rmSync(repo, { recursive: true, force: true });
    }
  });
});
