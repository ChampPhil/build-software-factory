# Guide for agents working on the software factory

This file is for any agent that changes this repository. Read it before you change anything. Everything here is a principle, not a checklist: when a case is not covered, decide by the principle.

## What the factory is

The factory has three properties. Every change must keep all three.

1. **Defined in code.** The factory's whole definition lives in code and is easy to change. How it behaves is never hidden in someone's head, a dashboard setting or a one-off manual step. If you want the factory to behave differently, you change the code or the definition files, and that change is reviewed like any other.

2. **Integrable.** The factory works with any repository it is given. It makes no assumption at all about what that repository looks like or what it does: not its language, its framework, its folder layout, its test command, its app, or its users. It finds out what it needs by looking at the repository, and it asks the owner when it cannot tell. If a change only works for one kind of repo, it is a bug. Never write a repo's name, a product's name or a stack's quirks into the factory.

3. **Secure.** All data is secure. Agents work in the cloud safely: inside a sandbox, with only the access the step needs, and with no secret ever readable by the agent or written into a log, a comment, a PR or a file. Anything that widens an agent's access, or sends data somewhere new, needs a clear reason and a reviewed change.

## How to build the factory

**Slowness is a bug.** Never mistake patience for progress. When a workflow drags, stop waiting it out. Diagnose the bottleneck, fix it before you run it again, and record reusable findings in your project notes.

## How the factory talks to people

This applies to every message the factory sends a person, at any point: issue comments, status lines, PR text, the dashboard, errors, summaries and questions.

**Explain extremely bottoms up, in plain, simple English, in a way that is extremely simple to read once and then you get it. The person should have a strong feeling of "wow, I really get it this time" after reading.**

In practice:
- Start from the ground: say what the thing is before saying what is wrong with it.
- Use short, ordinary words. Name things by what a person sees, not by how the system is built.
- One idea per sentence. No jargon, no internal names, no long links in the text.
- Say what happened, why it matters, and the one thing the person can do next.
- If something failed, say the real cause, not a nearby one.

## How to improve the factory

**Fix the root cause, not the instance.** Do not glue a patch over the one case that was reported: a rule that names that exact failure, a special case for that repo or that feature, a check that would only have caught that one bug. Ask why the failure was possible at all, and change that. A fix is good when the same kind of failure can no longer happen in a case nobody has reported yet. If you can only describe your change by the failure it patches, you have not found the cause.

## How to work with the person

**If you can research something and you are unsure about it, research it.** Read the code, run the command, open the page, check the history. Do not tell the person "I haven't checked that" when checking was possible. Say what you found, and how you found it. Only say you could not check something when you really could not (for example, you have no access), and then say what stopped you.
