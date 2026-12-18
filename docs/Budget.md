# Budget

The factory has a monthly budget in dollars and a limit per work item. Both are settings (`budget.monthly_usd`, `budget.per_item_usd` in `factory.yaml`) that you can change on the dashboard's Factory page.

## How it stops

The factory does not estimate and hope. On an API key, every model request an agent makes goes through a small local server the runner starts (`runner/src/proxy/llm-proxy.ts`). That server holds the real key, prices each request from the usage the model company reports, and refuses further requests once the agent has spent its allowance. It is the same server for every coding tool. It speaks five model protocols, one adapter each (`runner/src/proxy/adapters/`):

| Protocol | Used by |
| --- | --- |
| Anthropic Messages | Claude Code (and OpenCode's Anthropic provider) |
| OpenAI Responses | Codex; OpenCode's OpenAI and Azure providers |
| OpenAI Chat Completions | Copilot with your own key; OpenCode's OpenRouter, xAI, DeepSeek, Mistral, Groq, Together, Fireworks, Cerebras and custom OpenAI-compatible providers |
| Gemini | Antigravity with a Gemini key; OpenCode's Vertex provider |
| AWS Bedrock Converse | OpenCode's Bedrock provider (a Bedrock API key) |

When the allowance is spent, the server answers in the words that protocol's tool knows mean "out of money" (for OpenAI that is HTTP 429 `insufficient_quota`, which makes Codex stop after that one request instead of retrying). Calls the server cannot count, such as image or audio calls, are refused, not passed through.

**Every model needs a price.** Prices live in the code: Claude's in `runner/src/lib/prices.ts`, everything else in `runner/src/lib/model-prices.generated.ts`, built from the models.dev catalog (the one OpenCode reads for cost) by `runner/scripts/build-model-prices.mjs`. A model that is not on the list does not run on an API key: the run stops before it starts and says which model it could not price. (A Claude model that is missing from Claude's own list is charged at Claude's highest rate, so it can never count as free.) A call whose reply never says how much it used is charged from the size of what was sent and received.

Two kinds of cost cannot be seen from tokens, so they are switched off: Codex's web search is disabled in the config the factory writes.

Providers the factory cannot count yet are refused on an API key with a plain message. That covers anything that is not in the table above (GitHub Copilot's own models run on credits, not on a key). Bedrock is counted with a Bedrock API key (a bearer token) and Vertex with an express-mode API key; AWS IAM keys and Google service-account logins are not supported, because the proxy does not sign requests yet. Nothing runs uncapped without saying so. A subscription (Claude, ChatGPT, Google AI Pro) or GitHub Copilot credits are not billed per request, so the dollar cap does not apply to them; those runs are limited by their time and attempts (`limits.step_time_budget_sec`, `limits.max_attempts`) and by the plan's own limits.

- **Before a run**, the runner works out an allowance: what is left this month, and what is left for this item (`budgetAllowance` in `shared/src/spend.ts`). If almost nothing is left, the run stops before it starts and says so.
- **During the run**, the live meter on the dashboard shows what has been spent.
- **After the run**, the cost is added to `budget.json` on the data branch.

Product work may keep going a little past the monthly budget, up to `budget.product_work_hard_stop_pct` of it (110% by default), because a person is waiting on it. Everything else stops at 100%.

## Subscriptions

When the connected coding tool is a subscription (Claude Pro or Max, ChatGPT, Google AI Pro) or credits, no dollars are billed per request. The dashboard says "Included" and shows an estimate of what the run would have cost (for example "Included (~$0.32)"). Dollar limits never stop a run on a subscription.

## Actions minutes

The factory does not count GitHub Actions minutes. GitHub's own spending limit does that. A work job may run as long as the settings allow (every attempt's builder and verifier step budgets, plus time to start), up to the six hours GitHub gives one job; `bsf sandbox plan` works that out from `limits.step_time_budget_sec` and `limits.max_attempts`.

You can also give the key its own spending limit in the model company's console, a little above the factory's budget, so they stop it too.
