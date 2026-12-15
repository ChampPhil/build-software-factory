## This repository has a software factory

The factory is a set of automated helpers. You ask for a change, and they build it, check it, and hand it back for a person to approve.

Before you start any software work here, load the `build-software-factory` skill. If your tool cannot load skills, open the `SKILL.md` file in that skill's folder and read it.

Then ask the person which they want: the work done here, on this computer, or handed to the factory.

Either way, follow the rules in `.factory/guardrails/GUARDRAILS.md`. Each one is a rule the code must keep, and the factory checks every change against them.
