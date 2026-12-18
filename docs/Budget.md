# Budget

The factory has a monthly budget in dollars and a limit per work item. Both are settings (`budget.monthly_usd`, `budget.per_item_usd` in `factory.yaml`) that you can change on the dashboard's Factory page.

## How it stops

The factory does not estimate and hope. On an API key, every model request an agent makes goes through a small local server the runner starts (`runner/src/proxy/llm-proxy.ts`). That server holds the real key, prices each request from the usage the model company reports, and refuses further requests once the agent has spent its allowance. It is the same server for every coding tool. It speaks five model protocols, one adapter each (`runner/src/proxy/adapters/`):

| Protocol | Used by |
| --- | --- |
| Anthropic Messages | Claude Code (and OpenCode's Anthropic provider) |
| OpenAI Responses | Codex; OpenCode's OpenAI and Azure providers |
| OpenAI Chat Completions | Copilot with your own key; OpenCode's OpenRouter, xAI, DeepSeek, Mistral, Groq, Together, Fireworks, Cerebras and custom OpenAI-compatible providers |
| Gemini | Antigravity with a Gemini key |
| AWS Bedrock Converse | OpenCode's Bedrock provider (a Bedrock API key) |

When the allowance is spent, the server answers in the words that protocol's tool knows mean "out of money" (for OpenAI that is HTTP 429 `insufficient_quota`, which makes Codex stop after that one request instead of retrying). Calls the server cannot count, such as image or audio calls, are refused, not passed through.

**Every model needs a price, and the price list keeps itself current.** Prices are read from the models.dev catalog, the public one OpenCode itself reads for cost. A copy is checked in (`runner/src/lib/model-prices.generated.ts`) as a starting point, but each factory refreshes its own copy every day, in the same daily tick that checks for a new factory (`bsf prices refresh`, kept as `prices.json` on the data ref), so a price change reaches a run within a day and needs no release. The weekly `refresh-prices` job in the factory's own repository does the same for the shipped copy and opens a pull request for a person to check. Claude's prices are typed in (`runner/src/lib/prices.ts`, because they also carry the one-hour cache write and the model's limits) and are checked against the same catalog: the weekly job lists any difference and a test fails on it.

The catalog is data from the internet that sets how much an agent may spend, so a refresh is never taken on trust. A catalog that lost most of its models is thrown away. A model whose price fell by half or more, or to zero, keeps its old price and is named for review. A model the catalog stops listing keeps its old price, so nothing that was priced becomes unpriced. If the catalog cannot be reached, the old list stays, and when it is more than 14 days old the Spend page and the run log say so plainly. A model that is not on the list does not run on an API key: the run stops before it starts and says which model it could not price. (A Claude model that is missing from Claude's own list is charged at Claude's highest rate, so it can never count as free.) A call whose reply never says how much it used is charged from the size of what was sent and received.

Two kinds of cost cannot be seen from tokens, so they are switched off: Codex's web search is disabled in the config the factory writes.

Providers the factory cannot count yet are refused on an API key with a plain message. That covers anything that is not in the table above (GitHub Copilot's own models run on credits, not on a key). Bedrock is counted with a Bedrock API key (a bearer token). Vertex AI (a Google service account file) and Bedrock with AWS IAM keys would need the proxy to sign requests, which it does not do yet, so they are refused on an API key with a plain message. Nothing runs uncapped without saying so. A subscription (Claude, ChatGPT, Google AI Pro) or GitHub Copilot credits are not billed per request, so the dollar cap does not apply to them; those runs are limited by their time and attempts (`limits.step_time_budget_sec`, `limits.max_attempts`) and by the plan's own limits.

Copilot on credits has its own limit, `harness.max_ai_credits` (50 by default, one AI credit is one cent), which the runner passes as `--max-ai-credits`. The runner also asks Copilot for its usage file (`--usage-output-file`) and records the credits it used as dollars. If the file is missing, the run is recorded at zero. Every coding tool is also stopped by a time limit: `limits.step_time_budget_sec` for each step, and one hour when a caller names none (`DEFAULT_HARNESS_TIMEOUT_MS`). As a second guard, any tool that reports a running cost is stopped by the runner once it reaches the run's allowance (`budgetUsd` in `spawnJsonlHarness`).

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
