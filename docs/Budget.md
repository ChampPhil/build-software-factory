# Budget

The factory has a monthly budget in dollars and a limit per work item. Both are settings (`budget.monthly_usd`, `budget.per_item_usd` in `factory.yaml`) that you can change on the dashboard's Factory page.

## How it stops

The factory does not estimate and hope. With Claude Code, every model request an agent makes goes through a small local server the runner starts (`runner/src/proxy/anthropic-proxy.ts`). That server holds the real key, prices each request from the usage the model company reports, and refuses further requests once the agent has spent its allowance.

The other coding tools talk to their own service, so this server is not in their path and cannot refuse their requests. They are held back in other ways:

- **The providers behind OpenCode, on an API key.** OpenCode reports the cost of every step it finishes. The runner adds those costs up while the tool works and stops it when they reach the run's allowance (`budgetUsd` in `spawnJsonlHarness`, `runner/src/harness/common.ts`). The tool finishes the model call it is in, so a run can pass its allowance by at most one call. The run then ends with "Factory budget cap reached".
- **Copilot.** Copilot has its own limit, `harness.max_ai_credits` (50 by default, one AI credit is one cent), which the runner passes as `--max-ai-credits`. The runner also asks Copilot for its usage file (`--usage-output-file`) and records the credits it used as dollars, so the Spend page shows an estimate. If the file is missing, the run is recorded at zero.
- **Codex and Antigravity.** Codex reports tokens, not a cost, and the factory does not stop Antigravity at a dollar amount either. They are limited by their time and attempts (`limits.step_time_budget_sec`, `limits.max_attempts`) and by your plan's own limits, and you can give the key a spending limit in the provider's console.

Every coding tool is also stopped by a time limit: `limits.step_time_budget_sec` for each step, and one hour when a caller names none (`DEFAULT_HARNESS_TIMEOUT_MS`).

- **Before a run**, the runner works out an allowance: what is left this month, and what is left for this item (`budgetAllowance` in `shared/src/spend.ts`). If almost nothing is left, the run stops before it starts and says so.
- **During the run**, the live meter on the dashboard shows what has been spent.
- **After the run**, the cost is added to `budget.json` on the data branch.

Product work may keep going a little past the monthly budget, up to `budget.product_work_hard_stop_pct` of it (110% by default), because a person is waiting on it. Everything else stops at 100%.

## Subscriptions

When the connected coding tool is a subscription (Claude Pro or Max, ChatGPT, Google AI Pro) or credits, no dollars are billed per request. The dashboard says "Included" and shows an estimate of what the run would have cost (for example "Included (~$0.32)"). Dollar limits never stop a run on a subscription.

The factory says so where it matters: `bsf connect` prints it, and the dashboard shows it on the Spend page and on a run that is going. The words are: "This tool signs in with a subscription, so the factory can't stop it at a dollar amount. Each run is stopped by its time limit, and your plan's own limits apply." A subscription login cannot carry a per-request dollar cap, so the time limit and your plan's own limits are what hold the run.

## Actions minutes

The factory does not count GitHub Actions minutes. GitHub's own spending limit does that. A work job may run as long as the settings allow (every attempt's builder and verifier step budgets, plus time to start), up to the six hours GitHub gives one job; `bsf sandbox plan` works that out from `limits.step_time_budget_sec` and `limits.max_attempts`.

You can also give the key its own spending limit in the model company's console, a little above the factory's budget, so they stop it too.
