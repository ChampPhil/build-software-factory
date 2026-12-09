# Budget

The factory has a monthly budget in dollars, default **$35**, split into shares: product work 60%, gardening 25%, reviews and benchmarks 15%. Both are set from the dashboard's Factory page. Actions minutes are a second meter, and GitHub's own spending limit is what stops them.

**The factory does not spend past it.** Nothing is estimated: gh-aw stops each
agent at the money it was given, Anthropic's usage says what it spent, and the
factory keeps the books in one file on the data ref, `budget.json` (schema
`budget/2`): this month's spend per pipeline, the allowances of steps still
running, and the keys already charged.

**Before an agent step** (`bsf budget reserve`, run before the agent starts)
the step is given an **allowance**: what this month's budget and its pipeline's
share have left, less what running steps already hold and a small cap for the
step's threat-detection check, divided across the free run slots so steps can
run side by side, and capped by `limits.max_step_usd` if you set one. The role
workflow passes it to gh-aw as the agent's AI-credit cap (1 credit = $0.01), so
the agent is stopped when it has spent it. A step stopped that way can pass the
cap only by the request already in flight. If too little is left to give, the
step does not start and says why.

**After the step**, its cost is the sum of what gh-aw's firewall recorded for
each model request (`token-usage.jsonl`). The same figure is shown on the live
meter, charged to the budget and kept on the run. Only if that record is
missing is the cost worked out from token counts at Anthropic's list prices
(`runner/src/lib/prices.ts`, including Haiku's higher price for prompts over
100,000 tokens). `factory-budget-settle`, which every following agent step
waits for, adds the threat-detection run's cost and replaces the allowance with
the charge. Whatever cannot be measured is charged its allowance, never zero,
and an allowance nobody settles (a cancelled run) is charged by the rollup
after four hours.

**Every write is a compare-and-swap** on the data ref: the new `budget.json`
is committed on the very commit it was read from, and the non-forced ref
update fails if anyone wrote in between, so the writer re-reads and decides
again. Two runs reading the same last dollars cannot both be given them.

**Work that cannot fit waits.** Dispatch treats a pipeline as paused when what
is left of the total or of its share cannot give a step a useful allowance, and
a run's plan checks the same before claiming its item. Queued work then stays
queued until the month turns or the budget is raised.

**Shares.** Gardening (25% by default) and reviews and benchmarks (15%) stay
within their share. Product work may use whatever they leave, up to the whole
budget. Setup is charged against the total only.

**Actions minutes are not counted by the factory.** GitHub's own Actions
spending limit, $0 by default, already stops runners at a plan's included
minutes. On a private Free repository that is 2,000 a month;
`estimate-spend.mjs` projects them from the runs the factory has made here.

To see how many runs to expect, and what they have cost so far:

```bash
node $HOME/build-software-factory/skill/scripts/estimate-spend.mjs --repo owner/name
```

The key can live in its own [Anthropic Console](https://console.anthropic.com) workspace with a monthly spend limit a little above the factory's budget. Anthropic then stops the spending too.

The agents that do the factory's work run on Claude Code, because that is the harness whose spend the credit cap is proven to stop. The comparison is in [Architecture](Architecture.md), under Agent CLI adapters.
