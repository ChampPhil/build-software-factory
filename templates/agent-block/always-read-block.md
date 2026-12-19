## This repository has a software factory

The factory is a set of automated helpers that run in the cloud. You ask for a change, and they build it, check it, and hand it back for a person to approve.

Before you start any software work here, load the `build-software-factory` skill. If your tool cannot load skills, open the `SKILL.md` file in that skill's folder and read it.

Sort the work yourself. The person should never have to remember this.

- **Do it here, and do not ask:** brainstorming, planning, comparing options, explaining or reviewing code, and visual prototypes or mockups kept outside the product's code.
- **Send it to the factory, and recommend that:** anything that changes the product's code, even something small. When the idea is clear, write a short plan, show it, and ask: "Want me to have your cloud factory build this?" The answers are "Yes, send it (Recommended)", "Yes, have two builders race", and "No, do it here". Ask once for each piece of work. On a yes, run `./.factory/bin/bsf send-to-factory` as the skill describes. On a no, do the work here and do not ask again about it.

Either way, follow the rules in `.factory/guardrails/GUARDRAILS.md`. Each one is a rule the code must keep, and the factory checks every change against them. Run `./.factory/bin/bsf check-local` before you push.
