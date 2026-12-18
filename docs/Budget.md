# Budget

The factory has a monthly budget in dollars and a limit per work item. Both are settings (`budget.monthly_usd`, `budget.per_item_usd` in `factory.yaml`) that you can change on the dashboard's Factory page.

## How it stops

The factory does not estimate and hope. With Claude Code, every model request an agent makes goes through a small local server the runner starts (`runner/src/proxy/anthropic-proxy.ts`). That server holds the real key, prices each request from the usage the model company reports, and refuses further requests once the agent has spent its allowance.

The other coding tools (Codex, Copilot, Antigravity and the providers behind OpenCode) talk to their own service, so this server is not in their path and cannot refuse their requests. For them the run is limited by its time and attempts (`limits.step_time_budget_sec`, `limits.max_attempts`) and by your plan's own limits, and you can still give the key a spending limit in the provider's console.

- **Before a run**, the runner works out an allowance: what is left this month, and what is left for this item (`budgetAllowance` in `shared/src/spend.ts`). If almost nothing is left, the run stops before it starts and says so.
- **During the run**, the live meter on the dashboard shows what has been spent.
- **After the run**, the cost is added to `budget.json` on the data branch.

Product work may keep going a little past the monthly budget, up to `budget.product_work_hard_stop_pct` of it (110% by default), because a person is waiting on it. Everything else stops at 100%.

## Subscriptions

When the connected coding tool is a subscription (Claude Pro or Max, ChatGPT, Google AI Pro) or credits, no dollars are billed per request. The dashboard says "Included" and shows an estimate of what the run would have cost (for example "Included (~$0.32)"). Dollar limits never stop a run on a subscription.

## Actions minutes

The factory does not count GitHub Actions minutes. GitHub's own spending limit does that. A work job may run as long as the settings allow (every attempt's builder and verifier step budgets, plus time to start), up to the six hours GitHub gives one job; `bsf sandbox plan` works that out from `limits.step_time_budget_sec` and `limits.max_attempts`.

You can also give the key its own spending limit in the model company's console, a little above the factory's budget, so they stop it too.
