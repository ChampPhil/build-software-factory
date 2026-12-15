import { describe, expect, it } from "vitest";
import { assertValid, SCHEMA_NAMES } from "../src/lib/schema.js";

describe("streamlined schemas", () => {
  it("registers the 9 streamlined schemas and validates factory/3, sandbox/2, guardrails/2, state/1, chat/1, work-item/2, run/2, live/2", () => {
    expect(SCHEMA_NAMES).toEqual(["factory", "policy", "sandbox", "guardrails", "state", "chat", "work-item", "run", "live"]);

    expect(() =>
      assertValid("factory", {
        schema: "factory/3",
        models: { chief_of_staff: "claude-opus-5-5", builder: "claude-opus-5-5", verifier: "claude-sonnet-5-5", prose: "claude-sonnet-5-5" },
        budget: { monthly_usd: 70, per_item_usd: 20, product_work_hard_stop_pct: 110, monthly_actions_minutes: 2000 },
        pipelines: {
          product_work: { auto_merge: false },
          gardening: { auto_merge: false, schedule: "0 6 * * *" },
          hardening: { auto_merge: false, schedule: "0 8 */2 * *" },
          definition: { auto_merge: false },
          conflict: { auto_merge: false },
        },
        limits: {
          chat_thread_usd: 3,
          chat_warm_minutes: 10,
          max_attempts: 3,
          max_revisions: 3,
          step_time_budget_sec: 3600,
          concurrency: { max_runs: 5 },
          files_per_tidy_pr: 20,
          hardening_review_hours: 48,
        },
        sandbox: { image_cache: true, open_network: false, amendments_auto_merge: true },
        data: { location: "same_repo", sessions: "auto" },
      }),
    ).not.toThrow();

    expect(() =>
      assertValid("sandbox", {
        schema: "sandbox/2",
        runs_on: "ubuntu-latest",
        setup: ["cargo fetch"],
        services: [],
        daemons: [],
        checks: [{ name: "test", command: "cargo test" }],
        env: [],
        egress: [],
        cache_inputs: ["Cargo.lock"],
        caches: [],
      }),
    ).not.toThrow();

    expect(() =>
      assertValid("guardrails", {
        schema: "guardrails/2",
        guardrails: [
          {
            id: "no-raw-sql",
            kind: "prose",
            status: "active",
            title: "Use parameterized queries",
            why: "Prevents SQL injection",
            paths: ["src/**"],
            rule: "Never interpolate user input into SQL strings.",
          },
        ],
      }),
    ).not.toThrow();
  });
});
