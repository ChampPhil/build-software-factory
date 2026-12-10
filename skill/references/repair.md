# Repairing a failed boot

Read this before the first edit after a red boot, a red walkthrough, or a
role report that the sandbox could not exercise something. The local setup
agent follows it during setup. The cloud writer follows the same method,
in its own prompt, when it amends the recipe later.

The aim is a high-fidelity sandbox: the repo's own install, build, test, and
run, its own services, and its real dev credentials. A sandbox that boots and
is realistic except for one named yield is ahead of a sandbox that never
boots. Yield one stand-in that has been shown not to work here. Leave
everything that already works.

This method is for whatever the repo already is. A library with no server
does not grow a website. A repo whose finish line is its own tests does not
get those tests shrunk. Do not add a tool, a package manager, a framework
flag, or a catalog of hosts because some other repo needed them. A yield is
a line in this repo's recipe. It is not a new factory feature.

## Research for the one missing thing

When a role's sandbox report names something the sandbox lacked, research
that one thing before you edit: where the repo or the open web says the product
does it, whether a test mode exists, and what the product does without it.
Add what you find to `.factory/sandbox/research.md`, under the section it belongs
to. Never rewrite the file. Then answer the new finding in the record's
`from_research` list. After setup, the recipe workflow does this with its own
`research` job before the writer; on your machine, use a research agent the same
way the setup does (`phase-2-sandbox.md`, "Research first").

## The questions, in order

Answer these from the evidence, then edit. The evidence is `trial.json`
(the failing step, its exit, the tail of its output, `sign_in`, and each
probe), the walkthrough `report.json` and its screenshots when Stage 2 ran,
and the source the failing command actually ran.

1. **What already passed?** Name the steps and probes that were ok. Those
   stand-ins stay. The repair does not get to redesign them.
2. **What failed, in the trial's words?** The step name, the exit, the tail.
   The last line is a clue. Read the source it points at before you decide
   the cause.
3. **Which kind of failure is it?**
   - A **wrong fact**: a path, a port, a missing configuration name, a
     command other than the one the repo already uses to install, build,
     test, or run. Change that fact.
   - A **stand-in that cannot exist here**: the real service, the real dev
     key, or the real host has been tried, and this environment cannot
     provide it. Yield that one dependency.
   - A **factory failure**: the workflow, its lock, or the firewall rejected
     the run before the app was exercised. Fix that, or dispatch the
     walkthrough again once the factory copy on the branch is the fixed one.
     Do not punish the recipe for it.
4. **Can this stand-in still be the real one?** Prefer, in order, a process
   the repo already runs, a dev key already in `FACTORY_SANDBOX_ENV`, then a
   stateful local stub. `inert` is last, and only for an interactive vendor
   surface no stub can stand in for. A dev key that is present and works is
   not downgraded.
5. **Has this approach already failed?** The same error twice, or a second
   boot that fails one layer further down the same design, means the last
   edit did not touch the cause. Read the failing source. If the approach
   cannot work here, yield that one piece instead of pushing a third tweak.
6. **What will the next boot prove that this one did not?** If you cannot
   say, the edit is not ready.

## When to yield

Yield when any of these is true:

- The same approach failed twice.
- The dependency needs a person at a vendor screen (a captcha, a second
  factor, a personal login).
- No dev key for it is in `FACTORY_SANDBOX_ENV`, and the repo starts no
  local process for it.
- A dev key is present and the call still failed the same way twice (the
  vendor refused the sandbox, or the account has no quota).
- The firewall cannot express the access. A match-all token is not a host.
  A concrete host goes in `egress`, or that host is stubbed.

A yield replaces **that one dependency** with a stateful local stub under
`.factory/sandbox/stubs/<name>/`, with `hosts`, `port`, and `start`, and
records it:

```json
{ "what": "the dependency's name", "why": "Tried the real call twice; the vendor refused it the same way both times. No local process in this repo stands in for it. This dependency is a stateful stub. The rest of the recipe is unchanged." }
```

Put that object in `capabilities.not_exercised`. The `why` names what was
tried and what came back. It does not say "no egress", "unreachable",
"not needed to render", "third parties not stubbed", or "no provider keys".
Those phrases are rejected by `bsf sandbox check`.

Keep every other stand-in. Keep the repo's full test command. Keep every
journey that does not need the yielded piece. A journey that only exists to
talk to the yielded dependency is marked not exercised, not faked green.
The stub itself must answer in a way a probe can see: stored state comes
back on the next call. A stub that forgets, or returns an empty success, is
not a yield. It is a hole.

Then boot again. A yield that still does not boot is a wrong yield. Read
the new failure. Do not yield a second dependency in the same edit unless
the evidence names it too.

## What a small edit is for

A small edit is for a wrong fact inside an approach that can work: the port
the repo's own file names, the configuration name the code reads, the
command the repo already documents. Write the whole manifest again, with
that fact corrected and the rest intact.

A small edit is not the response to a stand-in that cannot exist. Changing
a header, a flag, or a comment and pushing is how a boot dies twelve times
with twelve different last lines. After the second failure of an approach,
step back to the questions above.

## Case studies

**A chain of different errors.** The install fails, then the build, then a
seed call, each boot a new last line.

Bad: patch whatever the last line names, push, and wait. The design is
never reconsidered. The identical-error breaker never fires because every
error string is new; the progress breaker does, after three boots that get
no further.

Good: list the steps that passed. The failing stand-in is the design
question. A wrong path is a one-fact fix. A third party that has failed
twice, with no working dev path, is one stub. The steps that passed stay
as they are.

**A third party refuses the sandbox.** The seed calls a host and gets the
same refusal twice.

Bad: change the client, the header, or the URL, and call the same host
again.

Good: that dependency becomes one stateful stub. The database, the app, and
every other key stay real. `not_exercised` names this dependency and the
refusal. The next boot runs the same commands.

**The suite is red.** The repo's test command exits non-zero.

Bad: add a filter, a path, or a marker so only the passing tests run, and
call the boot green.

Good: the command stays the one the repo declares. If the failures are one
dependency that cannot exist here, stub that dependency and run the same
command. If the failures are the app's own logic, the boot stays red and
the summary says so. A red suite does not mean the process never started.

**Stage 1 passed and Stage 2 never starts.** The trial reached the app.
The walkthrough job died before a journey was clicked.

Bad: redesign the recipe, or write vendor host names into a workflow
template.

Good: read the walkthrough log. A lock that does not match its source, or
a firewall that rejects a match-all token, is a factory failure. Refresh
the workflows from the skill and dispatch the walkthrough again. Hosts the
app calls, and that were not stubbed, belong in the manifest's `egress`
array as hostnames. Do not rerun the trial unless an install, build, seed,
test, or run command changed.

**A later amendment.** A role reports it could not exercise one provider.
The current recipe's other probes pass.

Bad: rewrite the working recipe. Stub a provider the role never mentioned.
Shrink the tests to make the new trial green.

Good: start from the current manifest. Keep every passing probe, the
sign-in, and the services. Add a session, a service, or one stub for the
gap the report names. The trial must still prove everything it proved
before. An amendment that only changes the sandbox, adds no host and no
secret, and proves at least what the current sandbox proves, can merge on
its own. A new configuration name waits for the person. Write the name.
Do not invent the value.

**A repo with no server.** A product with no server is still used by
someone: a person at a command line, a program that calls a library, a job
that runs on a schedule, a person with an app. The finish line is the repo's
own tests, and the record's `use` field says how it is used and what to save as
proof.

Bad: invent a website, a browser journey, and a run command so the sandbox
looks like a web app. Equally bad: leave `use` empty because there is no
address.

Good: `commands.run` and `app_url` stay null, `use` names the ways it is
used (each with what starts it if anything, how to tell it is ready, what the
agent uses, and what to save as proof), and the tier is `build_and_test`. A
dependency the tests cannot reach, and that cannot exist here, is still one
named stub. The test command stays whole.

## Factory failures are not recipe yields

Do not stub the app, drop a journey, or edit a passing command to get past
any of these:

- the firewall rejected `*` or another match-all token
- a workflow lock does not match its source
- the activation upload failed on DNS
- the runner was missing a tool the factory itself uses

Fix the workflow on the setup branch, recompile a changed agent markdown
with `gh aw compile`, push, and dispatch again. `workflow_dispatch` runs
the workflow file on the ref you pass. Pass `--ref` as that setup branch,
and pass the same branch as the `ref` input, after the fix is on it.

The trial runs on the runner and can reach the public internet. The
walkthrough, the builder, and the verifier run inside the firewall. A host
the app calls from inside that firewall is an `egress` entry or a stub.
CDN asset hosts stay real: do not stub them, and do not add them to
`egress`.

## After the edit

Run `bsf sandbox check` on the manifest, commit, push, and run `bsf setup
boot`; it records the boot from the files the run uploaded. Two breakers
stop the guessing. Two consecutive boots with the same error: read the full
log and the failing source before the next push. Three boots in a row that
get no further than the best boot so far, whatever their errors say: the
approach is wrong, and `bsf setup next` says so. Then either yield the one
stand-in (give it a stand-in and list it under `capabilities.not_exercised`)
or fix the factory failure in this repo's copy and write it in the setup
record. Choose yourself; do not ask the person. Do not push a third tweak of
the same approach.

Push to the setup branch. Do not push to the default branch. Do not weaken
a gate, skip the repo's tests, fake a key, or print a secret value.
