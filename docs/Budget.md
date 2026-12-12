# Budget

The factory has a monthly budget in dollars, default **$35**. Every pipeline draws on the same pool; there is no separate slice for gardening or reviews. Product work and fixing a merge conflict, since a person is waiting on them, may keep going past the plain budget, up to a grace percentage of it (default 110%); everything else stops at 100%. Both numbers are set from the dashboard's Factory page. Actions minutes are a second meter, and GitHub's own spending limit is what stops them.

**The factory does not spend past it.** Nothing is estimated: gh-aw stops each
agent at the money it was given, Anthropic's usage says what it spent, and the
factory keeps the books in one file on the data ref, `budget.json` (schema
`budget/2`): this month's spend per pipeline, the allowances of steps still
running, and the keys already charged.

**Before an agent step** (`bsf budget reserve`, run before the agent starts)
the step is given an **allowance**: everything this month's budget has left
(its grace percentage included, for product work and conflict fixes), less
what running steps already hold and a small cap for the step's
threat-detection check, and capped by `limits.max_step_usd` if you set one. A
step is given what is left, not a slice divided by how many steps might run
at once, so the first step to ask is the one that gets it; a second step
asking before the first settles waits. The role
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
is left cannot give a step a useful allowance, and a run's plan checks the
same before claiming its item. Queued work then stays queued until the month
turns or the budget is raised.

**One pool, with a grace for urgent work.** Every pipeline spends against the
same monthly total. Once it is spent, everything stops — except product work
and conflict fixes, which may keep going up to `budget.product_work_hard_stop_pct`
of it (110% by default), since that is work a person is waiting on. Setup is
charged against the total too, but only once, when the repository is first
set up.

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
