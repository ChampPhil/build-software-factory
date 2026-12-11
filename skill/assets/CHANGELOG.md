# Changelog

Dates are the day the work landed on `main`. Each release lists the schema
versions the runner reads and writes, because that changelog is what a user
sees in their upgrade pull request.

## v1.0.0

- Every agent is now told its limit. A step is stopped when its model spending reaches its allowance, and nothing told it where that was, so each step planned as if it had none. The runner now writes what the step has spent and may spend into the agent's folder, and every `bsf` command an agent runs ends with one short line, such as "Your limit: $1.20 spent of $3.53 (34% used)". It gets firmer at 60% and again at 85%, and it is the same for every role.
- The message for a step that ran out of money named a setting that cannot help: `limits.max_step_usd` only lowers a step's allowance. It now names what does: `budget.monthly_usd`, or fewer `limits.concurrency.max_runs`.
- A repository with no `.factory/sandbox/how-to-use.md` now gets a default one, written from the sandbox recipe on the runner and kept out of commits. It tells the agents how to reach and use the product, how to save proof, and that the app can be restarted with other settings (`bsf sandbox restart --set NAME=value`). A page the repository has is never touched. `bsf doctor` notes when there is none.
- An answer of "not possible here" is no longer believed when the agent was given a way to restart the app with other settings and never tried it. The report is sent back with the command to use, or with a reason that says no setting is involved.
- A sandbox no longer fails because a server outside the repo had a bad minute. A service container that fails to start, and an install, build or other sandbox step that fails with a network error (a registry answering 500, a timeout, a name that does not resolve), are tried again after 10, 30 and 60 seconds. A real failure is never tried again, and a failure that stays a network problem says so in plain words.
- A test that fails now gets one more run on the same commit. If it passes the second time, the check says "Passed on the second run" and shows what the first run printed. A test command that cannot start is not run again. Test output is also kept in the order it was written, and a line that repeats is shown once with a count, so the real failure is not buried under warnings.
- A check that is still waiting is no longer listed under "What failed" in the retry note. A gate that was skipped because an earlier gate failed now says so, instead of being called FAILED.
- The daily upgrade now sees a newer build with the same version number. It compares the list of installed files (`.factory/bin/MANIFEST`) with the release's, and the upgrade pull request says "a newer build of 1.0.0". The gates treat such a pull request as an upgrade too.
- Diagrams that Mermaid cannot read as written (a label starting with a slash, like `D[/waitlist]`) are fixed by quoting the label. This happens when the briefing is written, in the pull request text, and again when the dashboard draws it. The dashboard also checks a diagram before drawing it, and removes the error picture Mermaid used to leave at the bottom of the page.
- The numbering starts again at 1.0.0 so the public version is easy to understand. The code began as exactly what was released as 2.0.13; the changes listed below came after it. The earlier 1.x and 2.x entries below are its history, and they belong to the numbering that came before. A repository on an earlier 2.x release does not see 1.0.0 as an update, because the number is lower. Install it once by hand (re-run the setup skill's update step), and from then on upgrades arrive as usual.

- A promise nobody could check is no longer drawn like one that failed. On the pull request tab it is amber with a question mark, and its heading is amber; a failed promise stays red. One function now writes each promise line and says what it means, so the dashboard and the pull request agree.
- On the pull request tab the proof cards are one per row, as wide as the text and taller, with a line saying they open. They had been small, in a wrapping row. The demo now has proof (a phone picture, a recording, a document, a promise nobody could check), and the browser test fails if the cards shrink again or Not checked turns red.
- A recording of a page smaller than the video frame (a phone-size window on a desktop-size video) used to be stored with a big grey area beside the page. The grey is now cut off before the recording is stored, whatever window size the role chose.
- `bsf evidence add` now refuses, while the role can still fix it: a caption that uses a name from inside the program (`mobile_390_waitlist`), a blank screenshot, and a screenshot whose bottom third or more is empty space. The message says what to do: fix the page if it should fill the screen, or take the picture again in a window that fits it. A reviewer used to be the first to notice these.

- **A role has to look at a picture before it can say it holds.** `bsf look FILE` makes a copy of a screenshot with a thin bar added below it. The bar holds a short random code, and the numbers measured on the picture are printed (size, flat areas, flat strips at the edges). `bsf evidence add` needs that code with `--seen`. Without it the picture is recorded as "not looked at", never as holding. A retaken picture needs a new look. The factory does not read the agent's tool log, so this works the same on any agent host.
- **Contact sheets for recordings.** Every recording gets a sheet of frames taken across its whole length, with near-identical frames folded together, so a recording that never changes is obvious. `bsf sheet` lets a role make its own: chosen times, a grid, a zoomed region, or several pictures side by side. A sheet counts as a look only if it covers the whole recording.
- **The acceptance judge is visible on the pull request tab.** Queued, working with elapsed time and the things it will look at, then its answer, each problem next to its picture, and what the factory does next. The verdict text names who said no: the verifier, the judge or both.
- **No silent waits.** Every time the factory parks a change instead of acting, it records what it is waiting for and what ends the wait, and the pull request tab says so. A test goes through every decision so a new waiting state cannot be added without a reason.
- **A sandbox report no longer holds back a real rejection.** An open sandbox report made the factory wait for a repair even when the verifier or judge had named things the builder could fix, so a change could sit parked for good. Now a concrete rejection goes to the builder whatever the sandbox also lacks.
- **A promise left unchecked says why.** `not_checked` now carries a reason (tried and blocked, can't be done here, or not tried) and one sentence. A promise that was not tried is sent back to the builder to try. The dashboard shows the reason in plain words.

## v2.0.13

- The dashboard's Talk tab drew a person's message and the factory's plan as full-width cards, then capped the words inside at a narrower line length, so the right half of the card sat empty and the text looked squeezed. A person's message card now fits its words (up to a readable width), and the plan card's words fill the card. No other page had text narrower than the box around it.

## v2.0.12

- The correction hook is one person's choice (it sends what they type), but Claude Code keeps it in `.claude/settings.local.json` inside the repository. If the repository tracks that file, a commit of everything would share the hook with the team. The install now tells git to keep that file out of their commits, on this computer only: a file git does not track goes in the checkout's own exclude list (`.git/info/exclude`), and a tracked one is marked so git ignores local edits. Nothing the team sees changes, and turning the hook off undoes it. The other agents already keep their hook in the person's home folder.

## v2.0.11

- A guardrail the hardener added with its own script was never run on changes. Only the checks declared in the sandbox ran, so the new rule passed every pull request, and the 40 old cases recorded for it showed up as "down by 40". Found by hardening a real repository. The static run (used by setup, the gate and the nightly check) now runs every active `script` rule's command on the files in its scope. A file it fails on is one violation. A `script` rule with no command is reported as unable to run instead of being skipped.
- The hardener is told to record old cases with `bsf guardrails record`, so the gate and the record count the same way.

## v2.0.10

- The Guardrails page said "1 part of the app was also tried by using it" without saying which part. It now names the parts the guardrails that need the app were tried on.

## v2.0.9

- The Guardrails page said "0 of 1691 files were checked" when every file had been. The dashboard compared each file's own rule fingerprint with the fingerprint of the whole list, which can never match. The record now carries how many files still wait (`files_behind`), and the dashboard shows that. A record from before the count falls back to the last night's "waiting" number.
- Text in the dashboard's columns stopped at 40rem or 70ch while the rules, tables and notes beside it filled the column, so text looked pushed to the left. Text inside a column now fills it, up to 56rem.

## v2.0.8

- The dashboard's Proof section was thin next to the pull request on GitHub. It only drew files. It now shows what the briefer laid out, as the pull request does: the diagrams (drawn), the files it chose with its own captions, and the technical and conceptual breakdowns, folded.
- A second reader's doubt about a "not affected" guardrail check now shows on the dashboard ("A second look"), and the briefer is told about it, so the key things to focus on name each doubted check.

## v2.0.7

- "Merged with no edits" showed "Not measured yet" after every merge. The measurement was given the run's actor (an object) where it needed the pull request author's login, so it failed on every merge and the failure was swallowed. It now reads the author from the pull request.

## v2.0.6

Found by the first fresh install of 2.0.4 on a real repository, from the setup agent's own account of what the factory got wrong and from the dashboard.

- The install put its note in AGENTS.md even when that file was already over the prose budget, so the install's own pull request failed the budget. A file the note would push over the budget is now left alone and the note goes in a file of its own.
- The recipe check now refuses a way of using the product that is reached at a web address but has no `start`. It used to pass, and the trial then never started the app for three boots. Setup also tells the agent to let the start command print its logs to the terminal, where the trial shows them when the product does not come up.
- A 502 given by the factory's own proxy because the app was down or restarting is accounted for, not counted as an error from the app, so a rebuild during the walkthrough no longer fails it.
- Install adds `/.playwright/` to the repository's `.gitignore` (between markers; uninstall removes it), so the product's file watcher does not restart the app when the runner writes its browser settings.
- `bsf sandbox check` says, in the agent's own turn, when no static check is declared, because the static gate then checks nothing.
- A guardrail's proof command can use `{root}` for the repository; the examples are proved in a scratch folder with none of it around them.
- `estimate-spend.mjs --compliance` runs the skill's own runner with node, so it works on Windows without a hand-made summary file.
- A server error from GitHub itself (HTTP 500, 502, 503, 504) is tried again up to three times for requests that are safe to repeat. One such answer used to fail a factory step until someone re-ran it.
- The audit no longer says "its checks never ran" about the install and uninstall pull requests, which have no checks by design.
- Dashboard: a merge now rebuilds the index, so "Merged" on the Spend page no longer shows 0 until the next run ends. The Guardrails page rows are laid out properly. A pull request page shows the promises one per line with a mark, the key things to look at, and folds only the evidence.

## v2.0.5

Fixes one wrong failure found on the first request of a fresh 2.0.4 install.

- The factory/pr-report check turned red for a few minutes on a good change,
  with the title "The PR does not show its proof". The gates finish first and
  the briefer, which writes the key things to focus on and the breakdowns,
  starts after them. The check was judged in between, so it called those
  things missing when they had not been written yet. It now waits for the
  briefing in that gap and is judged when the briefer is done. A briefing that
  never comes is still judged, by the step that decides the run.
- The check's failing title now reads "The PR report is incomplete", because
  proof was not the only thing it could be missing.

## v2.0.4

Schemas: the sandbox record gains optional fields (`use`, `from_research`,
`download_caches`, `coverage_report.convert`, and `reader`, `config` and
`ignores` on a declared static check). Guardrails gain `tool.command` and
`tool.ext`. The pull request report gains two answers. Nothing is removed or
renamed.

- **A rule the sandbox cannot test is not added.** A runtime check added after
  setup was never done by anyone. Now a pull request that adds or changes one
  is checked on that check first: the verifier does it, and if it cannot be
  done the pull request fails and says why. A runtime check that setup could
  not do for a declared reason is saved as proposed, not active.
- **The verifier has two more honest answers.** "Not affected by this change"
  (with the reason) and "could not be done here" (with what was missing). Neither
  stops the change. The second one starts a sandbox repair by itself, so you are
  asked only if the repair keeps failing. Every active check now goes to the
  verifier on every change; it decides which ones the change can reach. This
  replaces the v2.0.3 rule that every check is owed on every change.
- **A second reader looks at every "not affected" answer.** After the verifier
  has finished, one model call reads the change and the reasons. If it
  disagrees, the pull request shows one note. It never stops the change and
  never starts another run.
- **A researcher runs before the sandbox is built.** It finds how the product
  already starts and is checked, marks each finding adopt, repair or build new,
  and writes `.factory/sandbox/research.md`. The sandbox record says for each
  finding whether it followed it. `bsf setup research-check` runs before every
  boot.
- **Nothing favours one kind of repository.**
  - The sandbox record says how the product is used (`use`), so a command-line
    tool, a job or a library is used the same way a website is. A record with
    only a web address still works as before.
  - Setup no longer refuses a repository whose language has no ready-made rule
    pack.
  - The verifier's and the walkthrough's instructions no longer assume a
    browser; the website steps live in one ready-made text.
  - The static check, the coverage report and the files the policy protects now
    come from what the repository declares, not from a built-in list of tools.
    A static guardrail names its own checker command and is proven on a bad and
    a good example. With nothing declared the gate says so plainly.
  - The readme, lockfile and dangerous-command checks (`bsf consistency`) are
    removed.
  - Names of a web framework and a sign-in vendor are out of the setup
    instructions.
- **Uninstall finds everything 1.0.2 installed.** It now removes the factory's
  entry in `.github/dependabot.yml` and both factory lines in `.gitattributes`.

## v2.0.3

- **The verifier does every guardrail check.** With 45 minutes to work, it
  spent 29 seconds and skipped three checks because "the change does not touch
  that code", so a one-file pull request stopped for a person. Its instructions
  now say a guardrail check is owed on every change, and a report that skips
  one is sent back once.
- **Retry runs the verifier again when the builder has nothing to fix.** A
  change that stopped because it could not be fully checked was rebuilt from
  the start. The builder changed nothing, no check ran again, and the request
  went straight back to stopped. The builder now only gets a change the
  verifier rejected.
- **Checking again finds the run that judged.** A later run that only planned
  and skipped every gate was read as "the gates already passed".

## v2.0.2

- **An upgrade keeps the rule packs a repository wrote.** Installing a new
  release removed every rule file in `.factory/rules` that the release did not
  ship, including the one the guardrail finder writes for the repository's own
  lint rules. The next check then said those guardrails pointed at nothing.
  Now only a file an earlier release shipped is removed.

- **The briefer does not start on a pull request with no request behind it.** It
  used to start and fail on a usage error.

- **A request with a title and no description no longer stops intake.** Its
  missing text was read as text, and the crash blocked every later request.
- **A request from the terminal can be answered.** `bsf request` now opens an
  issue. Before, the request had no page, so when the factory asked a question
  there was nowhere to answer and the request was stuck.

## v2.0.1

Fixes found by running 2.0.0 live on a real repository. No schema changes.

- **Setup can start.** The check before setup could not see the agents'
  prompt files and called every one missing.
- **The setup pull request opens.** Its step now has the model key its report
  needs, and its text is plain: no factory words, and it says why a repository
  has no guardrails yet.
- **A pull request is judged from where it branched off.** If the main branch
  moved on after the branch was made, the checks blamed the pull request for
  changes it never made, such as a guardrail added since.
- **The guardrail check no longer asks for every language pack's rules** to be
  listed, only the rules the repository wrote itself.
- **The runtime audit can run.** A runtime check named for a part the picture
  does not know is now checked whenever any file changes, not never.
- **Cleanup and hardening are not held by the very break they fix.**
- **Acceptance judge** only sends back what the change made or what was agreed.
- **A failed first build** no longer makes the builder wait nearly nine
  minutes, and the builder starts even when the app is down.
- **Failures show their real reason** and not an empty-token error.
- **Upgrade pull request** says in plain words when auto-merge needs a branch
  rule, and is merged straight away when it is already ready (GitHub will not
  wait for one). Doctor checks every role file, and tells the owner when a
  public repository has no Actions policy that lets the factory's workflows
  start. Preflight gives up on a slow network.
- **A guardrail copy checked out with Windows line endings** is no longer called
  out of date.
- **Installing the release a repository already has** no longer moves the
  owner's settings.
- **A pull request owes every running-app check,** even one worded
  differently from the picture, and the rollup keeps what a request is fixing.

## v2.0.0

Guardrails now work one way. This release changes how they are kept, so an
installed factory runs the setup skill's guardrail step again instead of
upgrading by itself. Schemas: `guardrails/1` and `garden-audit/1` are new;
`candidates` and the old report migrations are gone, and the schemas are
frozen again at this release.

- **One list of guardrails, in four kinds.** Static rules, formal checks,
  runtime checks and written rules live in one list. Setup builds all four and
  makes the code comply before the factory is switched on.
- **Formal checks are a gate on every change** that touches the code they
  cover, inside a time limit. Weakening any kind of guardrail needs a person.
- **Every builder is told every guardrail** before it works. The verifier must
  answer each runtime check, and the pull request shows "Guardrail checks".
- **The nightly cleanup is now an audit.** It checks the whole codebase
  against every guardrail and files a cleanup for every break, with no limit
  on pull requests. It only looks again at what changed since the last
  audit. Written rules are read by a small model and confirmed by a stronger
  one. `max_prs_per_run` and the `gardening_prs` setting are gone; the new
  `garden_flag` and `garden_confirm` settings choose the two models.
- **A guardrail finder** runs when the picture refreshes and files one
  hardening item with every guardrail it proposes. Hardening can add any kind.
- **A person's own agent is told the factory exists** by a note in the repo's
  always-read files, and `bsf request` files a request from the terminal.
- **One page for guardrails** on the dashboard, with accept and reject.
- **One way to upgrade.** The daily pull request is the only path. The pin
  workflow only names the trusted repository; the commit is resolved when the
  pull request is opened. The release is one commit, then a tag.
- **Setup talks plainly** after its first message, and a test keeps jargon out.
- The live proof reads the data ref through the API and can resume.

## v1.0.3

- **New releases reach an installed repository by themselves.** Once a day
  the factory looks for a newer release. If there is one, it opens a single
  pull request with the new runner, the agents' prompts and the new settings.
  A person presses Approve; the rest is automatic.
- **An agent's prompt is now a file you can read** in `.github/bsf/`. The
  role's workflow imports it when a run starts, so a new prompt needs no
  recompiled workflow.
- **Settings follow the defaults unless you chose them.** A setting that still
  holds an old default moves to the new one. A value you chose stays, and the
  pull request lists it with the new default beside it.
- **Workflow files still need one command.** The factory's App cannot change
  `.github/workflows/`. When a release changes one, the pull request says so
  and gives the command to run.
- **An agent checks its own work before it may stop.** When an agent tries to
  finish, the factory runs `bsf check` on every file it wrote. A wrong file
  sends the agent back with the exact reason, and it fixes it there and then.
- **A separate judge looks at what was made.** After the verifier, a second
  model is shown the captures of every screen, terminal or document the change
  touched, with the agreed promises and the repository's own rules for how
  things should look. It answers one question: would the person who asked
  accept this as finished? A "no" fails the change. The builder's next try is
  given the judge's words and the capture itself. The judge then says, for
  each earlier problem, whether it is fixed or still there.
- **The agent that makes something must look at it.** The builder, hardener
  and verifier cannot finish without a capture, viewed, of every surface
  their change touched.
- **A missing part is a factory error, never a stand-in.** When a record, a
  report, a key or a setting the factory relies on cannot be read, it says
  "the factory broke: …" and why, instead of quietly using something else.
  A report is never shown as another role's, and a promise is never credited
  by its position in a list.
- **One kind of answer per promise.** Each promise is answered holds (with
  what was seen), broken (with why) or not checked (with what was missing),
  and every problem is one list with where, what was expected and what was
  seen. The pull request leads with what changed, then what failed, then
  what was not checked.
- **Conflicts with the repository's rules are asked, not guessed.** When a
  request would need a file the rules forbid or that needs review, the work
  waits and the factory asks the owner in plain words.
- **What was agreed reaches every role.** The decisions, what was left out
  and the goal from the conversation travel with the work item.
- **No limit on the number of promises.** Each promise is one short sentence.
- **The agent sees only what it needs.** Its environment holds only the names
  its manifest declares, and app logs come through the factory, not the files.
- **The dashboard shows proof as small previews that open large**, never
  shows stale data after an action, and keeps keyboard focus in its dialogs.

### Found on a real repository and fixed before release

- **Agents can read the picture of the repository.** Their sandbox has no
  token, so they could not tell which parts of the product their change
  touched. A read-only copy is now given to them before they start.
- **The judge sees every capture of a part, not just one.** A single blank
  recording had hidden the verifier's good screenshots from it.
- **New proof on the same code is judged again.** When the builder's fix is a
  better recording rather than new code, the commit stays the same. Its
  checks are now run again to look at the new proof, instead of deciding
  from the old one. No attempt is used.
- **A retry says what really said no:** the tests, the code checks, or the
  review of what was made, with the reason in its own words.

## v1.0.0

- **Every request has promises, and code decides if they were kept.** The
  conversation (or, with no conversation, the spec) writes down what the work
  must do as a short list. The verifier answers each promise on its own:
  kept, not kept, or could not check. Code, not the model, turns those
  answers into pass or fail. The pull request ticks each promise.
- **The pull request and the dashboard show the same proof**, read from one
  record, so they can never disagree.
- **The work being judged never supplies its own judge.** Gates read the test,
  build and coverage commands from the default branch. A change to how tests
  run is judged both the old way and the new way.
- **Every failure is explained by its real cause and by who can clear it**:
  the factory, the person, or nobody until something outside changes.
- **A request keeps its history.** Each new attempt reads what the earlier
  ones tried, and every pipeline stops when it keeps failing instead of
  paying for the same failure again.
- **A closed issue stops its work.** Queued work is not started from an issue
  that is closed now, and a run that starts reads its issue first and stops
  if it was closed.
- **Data writes land or fail on the spot.** The factory's data branch moves
  with a compare-and-swap, and a write that lost a race reads the new state
  and tries again, so many runs can record at once without losing a write.
- **The factory keeps a picture of the repository.** An agent reads the code,
  writes down how the repository is laid out and how it runs, proves what it
  wrote, and refreshes it every four days. The roles that judge work read
  it. `bsf doctor` says when it is missing or old.
- **Messages are written once and never chopped.** A long message is kept
  whole and says so; it never fails a step.
- **A check can run the app with other settings**: `bsf sandbox restart --set
  NAME=value`.
- **Shorter role prompts.** Each role's prompt keeps the rules that change
  what it does and drops the rest.
- **The installer fits the repository.** Push workflows name the
  repository's own default branch, and an upgrade never reuses a branch name
  that is still on GitHub.
- **The local hook says what it keeps** before it is turned on: a private
  copy of what you type, on this computer only. `bsf local-hook --forget`
  deletes it.
- **A settings change replaces only the value it changes**, and leaves the
  rest of the file as it was.

Schemas: additive only, and every v0.9.0 record still reads. The summary
and the spec gain `promises` (the summary's one-sentence `goal` is no longer
required); the verifier report gains `answers`; a failure gains `who` can
clear it; a mined rule gains `rule` and `origin` (a person's own words are
no longer stored); `factory.yml` gains `picture` and `judge` models, a
`context` block and more `limits`; there is a new `picture/1` record.

## v0.9.0

- **No proof is required on a pull request.** The unconditional screenshot,
  side-effect proof and diagram on every product pull request, and the
  before-and-after on gardening, are gone. A change with nothing to watch says
  so. What stays is honesty about what is attached: a recording that is mostly
  one frozen frame, a blank screenshot, and proof taken against the wrong
  commit are reported as problems with that file. The builder and verifier
  prompts say the same.
- **A red base branch is caught before any model is paid.** The factory reads
  the checks already reported on the base branch's head and holds the request
  if they are failing, instead of building, failing and retrying. `/build-anyway`
  overrides it.
- **A held request says why, and is not started again.** A request now has a
  blocked state: a reason and the one action that clears it, shown on the
  issue, the run and the dashboard. While it is set nothing dispatches it
  (before, a held run ended green and was started again about once a minute).
- **Corrections are captured on the run and reviewed on a schedule.** What a
  person says (review comments, change requests, a push onto a factory branch)
  is recorded on the run. Nothing a person says starts a paid run by itself:
  hardening runs about once a day, reads everything captured since its last
  run, and files at most one hardening item. It files nothing when nothing is
  new, when hardening already has an open item, or when its circuit breaker has
  tripped (after a set number of finished runs in a row with no merged change).
- **Mining reads only the person's own words**, with an instruction check
  before any model is used. Two tools have a reader of their own, and only
  those two were checked against real data: Claude Code and Cursor. Past
  sessions of any other tool are not read at all. (An earlier version of this
  entry said there was a reader for each of memex's 18 session sources. That
  was not true.)
- **Setup learns what a repo's surfaces are** instead of assuming a web page.
  `bsf surfaces discover` lists them (web page, server-rendered page, mobile
  screen, desktop window, terminal session, generated document, API only, or
  other), the owner confirms or edits the list, and it is saved as
  `.factory/definition/capture-profile.json`. Each kind maps to written guidance
  for the agents; it gates nothing. UI detection no longer treats only
  JavaScript frameworks as a UI.
- **More languages and runners.** Rule packs for PHP, Kotlin, Swift, C, C++,
  Scala, Elixir, Dart and shell join the eight that existed, and preflight
  names all seventeen. The tests gate recognises a cut-down suite for pytest,
  jest, vitest, go, cargo, rspec, maven, gradle, dotnet, phpunit, mocha,
  minitest and mix test. The consistency checks (documented script missing,
  dependency not locked, runbook command changes state) read each ecosystem's
  own scripts and lockfile (Python, Rust, Go, Ruby, PHP, Elixir, Gradle and
  Maven, .NET, Make, just, and the yarn, pnpm and bun lockfiles), so they no
  longer need a `package.json`.
- **More context files are read**, for the other agent tools' conventions
  (for example `.github/copilot-instructions.md`).
- **Setup's first screen says which agents run where**: the cloud agents and
  the conversation agent run on Claude Code and Anthropic only (every repo
  needs `ANTHROPIC_API_KEY`), while the agent that sets the factory up can be
  any harness.
- **One dispatcher for every run.** A request's `runs` lists only the runs it
  started; where a finding came from is `found_in`. A conflict dispatch keeps
  its own dedupe.
- **Dropping work leaves the owner's issue open** unless `--close-issue` is
  given, and the comment says it is from the factory. A `/retry` that the shell
  rewrote into a path is answered, not ignored.
- **Counts and spend.** "Merged" counts every merge, and "no edits" is measured
  at the merge from the pull request. The spend page's share bars use the
  runner's own mapping, with the cycle figures together and a compact summary.
  A gate's history keeps each failure's detail.
- **Doctor and installer.** `bsf doctor` names the update install (not a
  full re-run of setup) for a missing shipped file. The installer creates
  `factory/install` or `factory/update` from the default branch unless
  `--no-branch` is given. `bsf` infers the repo from `origin`.
- **Dashboard**: the blocked state, the hardening breaker note, and artifacts
  (images, recordings) shown at a readable size.

- **Every moment has a name.** A run records the phase it is in (waiting for a
  runner, starting up, working, handing over, waiting on checks, waiting on a
  person, paused, blocked, done) with when it started, and the dashboard says
  "Spec done. Waiting for a runner to start Build, 1m 10s", or "no update for
  N min" when the heartbeat goes quiet. `bsf run phase` sets it. The sandbox
  sub-step that used to be `live.phase` is now `live.detail`.
- **A reply to a request waiting on a person resumes it.** A trusted comment
  clears the hold and requeues the request with the comment as context.
- **Later attempts reuse the pull request.** A request that already has an open
  factory PR is retried on that branch (rebased when needed) instead of opening
  a new PR for every attempt.
- **The spec reads the repo's own contribution rules** and raises a conflict
  with the factory's limits at the top of its plan, before the build.
- **Evidence is recorded, not just attached.** The verifier and builder record
  each artifact with `bsf evidence add` (what it addresses, what it showed,
  whether anyone looked at it). The briefer cites artifacts by id, the PR prints
  the author's own line beside the briefer's caption, and the dashboard's Proof
  view groups them by acceptance check.
- **Guardrails show their source and can be removed.** Each shows the
  sentence it came from and whether it is enforced outright. Remove opens a
  reviewed change; nothing is deleted silently. Rules below the promotion
  bar (an instruction, specific, scoped, repeated or confirmed) are listed
  once for review.
- **The spend page explains the pace** (when the budget runs out, what failed
  attempts cost) and shows what hardening bought.
- **The briefing is as short as the decision allows.** No diagram quota and no
  required proof; it also writes a short account when the gates fail.
- `bsf migrate found-in` moves evidence runs off existing requests' `runs`
  into `found_in` (run once per factory; safe to repeat).

### Upgrading

1. `npx skills update -g`, then run the installer on a branch of your
   repository and open the pull request with the body it writes
   (`references/re-running.md`, update mode).
2. `factory/gates` should read "Upgrade: every file matches v0.9.0". Approve
   and merge.
3. Role workflows and their compiled locks change (briefer, builder, verifier,
   hardener, and the host variants); the update pull request carries them.
4. Hardening is now a scheduled job and keeps its state in the data ref
   (`schedule/hardening.json`); dispatch keeps `dispatch-claims.json` there.
   Nothing to set up.
5. Once, run `bsf migrate found-in` so old requests keep only their own runs.
6. To get the surface profile on an existing factory, run
   `bsf surfaces discover --write` and review `.factory/definition/capture-profile.json`.

Schemas (additive): new `capture-profile.json`; `work-item.json` gains
`blocked` and `found_in`; new `evidence-manifest.json`; `live.json` and `run.json` gain phases; `index.json` gains the `hardening_breaker` metric; `rulepack.json`
accepts the new languages.

## v0.8.0 (2026-12-05)

- A change that uses the clipboard, `crypto.subtle`, a service worker or a
  `Secure` cookie can be verified: the agent's browser treats the app's address
  on the runner, `http://host.docker.internal:8787` and no other, as a secure
  context, in the full Chromium (the headless shell ignores the switch).
  The agent's `playwright-cli` is told where its browser settings are
  (`PLAYWRIGHT_MCP_CONFIG`) instead of finding them in its working folder, which a
  verifier that changed folder never saw. Proven on a GitHub runner.
- gh-aw no longer opens "[aw]" issues about the factory's runs (an incomplete
  or failed run, a failed job, a missing tool, a detection warning): the
  factory reports these on the request itself.
- An agreement is heard while the conversation repairs a write GitHub dropped:
  the repair no longer waits on each write in turn (a build started 59 seconds
  after `/agree`), and no longer replays old changes over newer ones (the record
  lost the corrected summary and the old one was agreed to). A finished
  request's run record lists the agent gate beside the others with its real
  result, and names its conversation's run, cost and activity; `bsf watch`
  follows the pull request's checks and the verifier's feed (now put on the
  pull request's commit), and ends "ready" only when they pass, otherwise
  "checks failed: which". Schemas: `run/1` gains `conversation` and the gate
  `agent`.
- A step the model proxy stopped at its cap (HTTP 403 max-AI-credits, which
  read as "Failed to authenticate") now says it stopped on budget, with the cap,
  the spend and what to change, on the status comment, the issue and the run
  record. It is not retried; a partial change stays a draft on an escalated
  item, and a stopped verifier never passes.
- A planned agent verification passes only on the verifier's own `pass` for the
  commit: an agent refused, over budget, skipped or crashed fails the gate even
  when its job ended as a success, a later gates run on the commit verifies it
  again, and triage, reproduction, hardener, spec and builder are likewise
  proven by their agent job. A run that opened no pull request and lost its
  finishing step now gets its run record.
- `bsf watch` reads the factory's records over git, says a spent request limit
  once and waits it out instead of asking again every five seconds.
- A conversation read while GitHub had dropped one of its writes keeps what was
  already said: a changed summary is v2, not a second v1.
- A busy factory no longer spends GitHub's hourly limit on itself: the data
  ref is read over git in Actions, a conflict scan no longer restarts a rebuild
  that is already queued (a run every 22 seconds), and a settle the limit
  blocks keeps its hold for a rollup to charge from the step's measure, never
  at the allowance for want of a request.
- Much less of that limit is used: the merge queue asks a draft nothing and a
  change whose gates have not passed only for its checks (71 requests a pass to
  27 on a repository with 15 open PRs); gh-aw's daily AI-credits check, about 80
  requests per role on a pull request, is off, and `bsf budget reserve` holds
  the same 24-hour limit per role; `factory-run` no longer runs a second rollup.
- A spent limit is harmless: a rollup waits for the reset and finishes any run
  whose own finishing step failed (report published, PR ready, run recorded),
  a failed request is never read as "setup has not finished" or "that run is
  over", and a refused retry dispatch is made again.
- Claude Code's footer link is no longer redacted out of pull request text.

### A request is talked through live, and nothing is built until you agree

Asking for a feature took five and a half minutes to get a first question, and
every answer cost another fifteen. The conversation ran as a full agent job.

- A repository whose own CI check judges the tests still gets a coverage report:
  the coverage gate runs the coverage command when nothing has written one.
- **`factory-talk` is a plain job outside the pipeline.** It starts as soon as
  the request is filed, reads the repository with read-only tools, and streams
  what it looks at and what it writes onto the issue. A reply is answered in
  seconds while the job waits, and wakes it when it has parked.
- **It asks what it needs,** independent questions together, and says what it
  will build. No message is cut off.
- **One structured step: Agree.** A summary says what will be built, the goal
  it is checked against, your decisions and what is left out. Reply `/agree`,
  press **Agree** in the dashboard, or say so plainly. Any other reply keeps
  the conversation going and brings the next version. `factory-run` starts the
  moment you agree.
- **The dashboard's conversation is a chat.** Messages stream in, with what
  the factory is looking at; your reply shows at once; the summary is a card
  with its versions; a line says whether it is writing, waiting on you or
  paused, and what the conversation has spent against its allowance.
- After agreement the run is: reproduce (bugs only), spec, builder, verifier.
  The `brainstorm` role, its lock and the `bsf brainstorm` commands are gone.
- Settings: `models.brainstorm` (defaults to `models.triage`),
  `brainstorm.effort`, `brainstorm.idle_minutes` (20), and
  `limits.brainstorm_usd` (1).

### Answers are never stranded

- A run that has finished its work no longer counts as running while GitHub
  tears it down, so an answer arriving then starts the next run. The end of a
  run, and a rollup after every run, both dispatch what is waiting.
- `/retry` on an issue with no open item starts it again, and always says what
  happened. `bsf dispatch <issue>` and the dashboard's **Start now** start a
  queued request by hand.
- A stop says what is true: it quotes why the step stopped, a failure of the
  factory itself is named as that and asks nothing of you, and a run with no
  pull request does not ask you to push to one.

### Money is measured, not estimated

- Each step is handed an allowance out of what its pipeline's month has left,
  and gh-aw's proxy stops the agent at it. Per-role caps are gone;
  `limits.max_step_usd` is yours to set if you want one.
- A step's cost is what the proxy metered, request by request, and the live
  line, the step record, the budget and the run record all show that one sum.
- Claude Haiku 5.5 is priced by prompt length, as it is billed. Earlier
  releases charged the budget its long-prompt price for short prompts, about
  eight times too much.

### What you watched is kept

- A finished run shows each step with its time, cost, model, full activity and
  links to its check and job, in the dashboard.
- `bsf watch <issue>` follows a request from the conversation through every
  run until its pull request is ready, and reads the repository from `origin`.

### Installing and upgrading

- An upgrade writes only files that differ (a line-ending difference is not
  one), writes its pull request body outside the repository, and no longer
  reports the runner pin as removed.
- **The upgrade pull request is checked against the release.** Each install
  records `.factory/bin/MANIFEST`. When every changed file is exactly what the
  release ships, `factory/gates` passes and says so; otherwise it lists the
  files that differ.
- The audit says nothing about `factory/policy` where the branch does not
  require it, and `bsf doctor` reports the enforcement mode.
- The host-access builder and verifier and the decision-only triage have their
  own names in GitHub, and CI compiles every template in gh-aw's strict mode.

### Found on a real repository and fixed before release

- **Replies are quick.** A waiting person is answered before the write is
  checked, a first reply shows as read while intake is still recording it, and
  `/agree` is one commit, so the build starts without waiting on intake.
- **A write GitHub drops is made again.** An agreement is no longer answered
  "That summary has been replaced" because a transcript write was lost.
- **A like title is not a duplicate.** The conversation sees only work whose
  issue is open, with what each one asks for.
- **A coverage failure names the changed lines no test runs,** and sends them
  back to the builder instead of waiting for a sandbox repair.
- **The app under test stays up.** Edits made just after a start are applied
  rather than dropped, and an app that exited restarts on the next edit.
- A check the sandbox cannot run is no longer judged a failure of the change:
  the verdict is `could_not_verify`, which does not pass the gate and does not
  send the builder back.
- A write GitHub drops is made again for every record, not only requests and
  the ledger: audit verdicts, step records, run records and reports.
- A build that finds nothing to change says so on the issue and waits for you,
  instead of building twice more and stopping. A stop is not announced after a
  `/retry` has already restarted the work.
- A verifier that never started is no longer reported as crashed.
- A run that waited on its gates keeps its start time and its build's steps
  when it finishes, and a bug's reproduce step is counted once.
- **A spent rate limit is called that.** The dashboard no longer reports GitHub's
  rate-limit refusal as a missing permission; it says the limit is used up and
  when it resets.
- **A finished run reads in order.** Its steps are listed in the order they
  worked, a bug's reproduce step is called that while it runs and after, and it
  shows only the proof its own steps made. A phone shows each step's time,
  tokens and cost, and every request tab.
- **The conversation opens at its latest message** and follows the writing
  above the composer. Nested lists keep their numbering, what the agent said is
  shown without Markdown marks, gh-aw's signature line is left out, a closed
  request says it was closed rather than turned down or paused, and spend under
  a cent no longer reads as $0.00.
- An update removes the `.factory/bootstrap-pr.md` an earlier release
  committed.
- **The factory uses fewer GitHub requests.** Rollup and budget verify read
  records a hundred to a request, a waiting conversation uses conditional
  requests, and a budget settle waits out a spent hour instead of being
  cancelled.
- Every budget charge records its step in the same commit, checked and made
  again if GitHub drops it, so the two records agree. A data ref that cannot be
  read is an error rather than an empty one.

### Upgrading

1. `npx skills update -g`, then run the installer on a branch of your
   repository and open the pull request with the body it writes
   (`references/re-running.md`, update mode).
2. `factory/gates` should read "Upgrade: every file matches v0.8.0". Approve
   and merge.
3. **This month's spend is corrected once.** The first rollup re-prices this
   month's step records from the proxy's own meter, so `spent_usd` for the
   month drops where Haiku steps were overcharged. Earlier months are left as
   recorded.
4. A request that was in the middle of the old brainstorm continues as a
   conversation on its next reply.

No new secrets or App permissions.

Schemas (all additive): `brainstorm.json` gains the conversation's state,
summaries, agreement, issue, spend and each turn's author and activity;
`factory.json` gains `models.brainstorm`, the `brainstorm` settings,
`limits.brainstorm_usd` and `limits.max_step_usd`; `work-item.json` gains the
`in_conversation` status; `run.json` gains `summary`, `activity` and the
`asked` and `talked` outcomes; `step-report.json` gains the `proxy` cost
source; and the role names include `reproduce`, `talk`, `setup` and `other`.

## v0.7.0 (2026-12-04)

### Red means the factory is broken, nothing else

People merge their own pull requests seconds after a push, before the gates
have started. The audit on that push found no gates, failed, and stayed red
on the dashboard, though the gates passed minutes later every time.

- **The audit settles.** On a push it waits, up to twenty minutes after the
  merge, for the merged PR's gates to finish. A gates run that finishes later
  settles it again, through a new `workflow_run` trigger.
- **Three verdicts:**
  - **ok** shows nothing.
  - **Merged early** (the gates passed afterwards) is a quiet note under
    "Landed recently".
  - **Needs attention** is a neutral `factory/audit` check and an amber
    Briefing item with the one action that fixes it, such as "Revert #N, or
    fix it forward".
- **Only an audit that could not run is red.** The run itself is green
  whatever the audit finds.
- **Amber across the dashboard.** Failed, stalled and stuck requests are amber
  with an action. Red is kept for "the factory cannot run".
- **The gardener's quiet nights stay green.** A night with nothing to clean
  ends in `noop` and writes no picks. Filing them crashed on the missing file.
- **A verifier that never started is not a crash.** When a gate before it
  fails, the verifier is skipped. The PR report called its missing report "a
  crashed step"; now the failing gate is the only news.
- **A role's report is checked after it is stored.** GitHub now and then
  drops a write to the factory's data. A verifier's report was stored and then
  gone, and the PR said the verifier had crashed. Reports are now checked
  after they land, and stored again if they were dropped.
- **A direct push says only that.** Its audit no longer adds "not yet linked
  to its pull request" beside it.

### A person's word acts at once, and can end the work

- **Optimistic everywhere.** An answer, retry, drop, merge, close, reopen,
  settings change or candidate decision shows as done the moment it is taken.
  - Each is held until the factory's data confirms it, and is no longer
    dropped after 60 seconds.
  - After ten minutes with no confirmation, the dashboard says so once.
  - While anything is waiting on confirmation, the dashboard checks every 5
    seconds instead of every 15.
- **Answers show at once.** An answer appears at once in the request's
  conversation, wherever it was typed. It leaves "Needs you" straight away.
- **A reply can stop the work.** Intake reads each trusted reply for what the
  person wants, using the router's small model:
  - **Go on:** as before.
  - **Already done** ("already fixed on my side"): "Alright, I'll stop here.
    Closing this as done." The item is dropped, its runs (including one still
    waiting to start) are cancelled, its PR is closed, and the issue is closed
    as completed. No run starts.
  - **No longer wanted** ("never mind"): the same, closed as not planned.
  - **Can't tell:** one short question back, and nothing starts.
  - **If the model fails:** the reply counts as "go on". An outage never
    closes a request.
- **Closing the issue stops the work.** `factory-intake` now hears `closed`.
  A merge closing the issue of a change in review is not a stop.
- **The conversation can stop too.** When the person says stop mid-
  brainstorm, the agent runs `bsf brainstorm stop --why done|unwanted`. It is
  the same stop, and the run ends there: a stopped conversation never goes on
  to the spec.
  - A reply to a conversation that is going is that conversation's to read.
    Intake leaves it alone, so the stop is made, and said, once.
- **The dashboard's Stop is the same stop.** It cancels a run still waiting
  to start, and says "Alright, I'll stop here." on the issue.

### Watch the factory work, as it works

Until now a running step was a black box until it ended. Now every agent step
reports what it is doing while it does it.

- **`bsf live`** runs beside each role's agent, on the runner, never inside
  the agent's sandbox. It reads the agent's activity and the API proxy's
  exact spend, and every 30 seconds at most (a heartbeat every 2 minutes) it
  updates a check run named `factory/live: <role>`. Its title reads like
  "Builder: running npm test, $0.84 of $2.50, 6m 10s". Everything published
  goes through the sandbox's redaction first.
- **The request issue** gets one status comment, edited in place, with the
  stage, the latest activity, spend so far and links. Editing sends no
  notification.
- **The pull request** shows the live check while a step runs, and its body
  says "In progress" with a link to it until the step ends.
- **Each Actions job** writes a step summary: the timeline, spend and result.
  The plan job writes which steps it chose and why.
- **Inside a step**, the sandbox names its phase: installing, warming up,
  loading the seed data, ready.
- **`bsf watch <issue | work item | run>`** prints the same feed in a
  terminal, and setup's progress watch prints what the walkthrough agent is
  doing.
- **The dashboard** shows a live feed on every running request: the latest
  lines easing in, a ticking clock, spend against the step's cap, and how
  fresh the news is (quiet after 3 minutes, possibly stalled after 10). The
  Briefing's spend line counts what running steps hold, the tab title and
  icon carry the count of things waiting on you, and the Factory page can
  turn on browser notifications.
- **The Spend page shows step records again.** It looked for them under the
  factory's run id; they are filed under the Actions run's.
- Additive schema fields: `live.json` `phase`, `updated_at` and `progress`.
- **Retrying is not broken.** A request on its second try is shown in amber,
  not red. Red is kept for a factory that cannot run.

### Each run gets only the steps it needs

A README typo on the owner's repo (`factory-run #128`) spent fifteen minutes in
triage: ten installing browsers, a minute and a half starting the app, and 19
seconds of model work. Its router call had failed and nothing said why, so
the request took the full product pipeline.

- **Triage decides without the app.** Every triage job now runs
  `factory-role-triage-light`: no browser, no sandbox, no command cache.
  The full triage role runs only as the `reproduce` job, for bugs.
- **Small text fixes are tidying.** The router sends a typo, a wording fix,
  a docs or comment edit to `gardening` (builder and verifier only).
- **The tidy label works however it arrives:** the form, a `[Tidy]` title, a
  dashboard request, or the label added later to a waiting request.
- **The router is tried twice**, and when it still gives no answer the work
  item keeps why (`routing.detail`, an additive schema field).
- **Each role declares what it needs** (`# bsf-needs:`), and a template that
  provides anything it does not declare, or declares anything it does not
  provide, fails. The table is in `docs/role-capabilities.md`.
- **No GitHub MCP server in any role.** No prompt used one; gh-aw started it
  by default in every agent job.
- **The cloud setup agent has no browser**, which its prompt said not to
  use, and **the hardener's prompt asks for captured output** rather than a
  video it had no recorder for.
- **Gate 2 skips the sandbox when the repo's own CI test check judges the
  commit**, and starts it only if that check never reports.

Schemas: `work-item.json` gains `routing.detail`, and `live.json` gains `phase`, `updated_at` and `progress` (all additive).

## v0.6.1 (2026-12-04)

**The brainstorm conversation works past its first question.** On v0.6.0,
every product request stopped at brainstorm: the agent asked its question,
then could not read the answer or say anything else, and the request was put
back in the queue to fail the same way.

- **Why.** The agent runs inside AWF, which lets the first process that
  reads a token keep it and clears it for every process that one starts.
  Claude Code read `GH_TOKEN` first, so each `bsf brainstorm` the agent ran
  had none ("gh: To use GitHub CLI in a GitHub Actions workflow, set the
  GH_TOKEN…").
- **Fix.** The token never enters the agent's container. A new conversation
  service, `bsf talk`, runs on the runner and holds it, listening on a socket
  under `/tmp/gh-aw`. Inside the container, `bsf brainstorm say|frame|wait|
  close|reject` send their arguments there. The service runs only those five
  commands, only for this run's work item and only on its issue.
- **The rule that stops this class.** The role-runtime check now fails any
  role template that passes a credential into the agent through
  `engine.env`, apart from the engine's own model key, which AWF keeps from
  the agent. A command that needs GitHub must reach it through a service on
  the runner.

Found while proving it live, on the ledgerly harness, request #23:

- **A quiet poll no longer kills `wait`.** `gh api -i` exits non-zero on 304
  Not Modified, which is the answer a conditional poll expects most of the
  time. The client now reads it as "nothing new". Before this, a conversation's
  `wait` died on its first quiet poll.
- **Every role ends with a safe output.** gh-aw marks a run that ends with
  none as failed (`missing_terminal_safe_output`). Brainstorm posts through
  `bsf`, so even a good conversation ended with none and was reported as a
  failure. Every role's prompt now ends with `noop` when nothing else fits,
  and a test keeps it that way.
- **A reply while the agent is thinking stays in the conversation.** Intake
  counts a conversation as live only while its heartbeat is under 90 seconds
  old, and only `wait` refreshed it. While the agent wrote its next turn,
  which took longer than that, a reply put the item back in the queue beside
  the run still talking. The conversation service now keeps the heartbeat
  for as long as the agent runs.
- **A reply while the conversation is held never restarts the work,
  whatever the ledger says.** The first answer requeues the item, and the run
  it starts holds the conversation while the item still reads "queued"; a
  second comment then started another run beside it. Intake now checks for a
  held conversation on any open item before reading the reply as an answer.
- **The hold is judged when intake runs, not only when the comment was
  posted.** Intake starts a minute or more after a comment, and by then the
  holder has written a newer heartbeat; measured against the comment's time
  that heartbeat looked like one from the future, the conversation looked
  abandoned, and a second reply started two more runs (seen on the harness,
  #39). Two replies read in one batch now also build on each other, with one
  acknowledgement between them.
- **The rollup never dispatches an item whose run is still going.** Such an
  item was dispatched again after every rollup. Its concurrency group
  cancelled each new run while it was pending, and each cancellation woke the
  rollup again: a new run every 80 seconds. The rollup now asks Actions
  whether the run in each live record has finished, and counts a run that is
  queued or waiting before it has written anything: `factory-run` now names
  its work item in the run's name.
- **A question is asked once, even when GitHub's rate limit runs out.** On
  harness #41 the installation spent its 5,000 calls an hour. The agent's
  question was posted, then could not be recorded, so the agent asked it
  again and the conversation ended. Three changes:
  - The runner's GitHub client now waits for a spent limit to reset (up to
    15 minutes in Actions) and tries again, rather than failing partway
    through a change.
  - `say` and `frame` read the issue first: when its latest comment is this
    very question, it is recorded instead of posted again.
  - Each turn is one write, made on the head it was read from and retried
    when another writer lands first.
- **A request is never taken in twice.** GitHub let a non-fast-forward
  update replace intake's ledger write. The next intake saw #41 as missed,
  made a second work item for it and said "Got it" twice. Recording a
  request and every ledger write are now checked after they land, and made
  again if they were dropped, as budget writes already were.
- **An item is dispatched once.** An item reads "queued" until its run's
  first job starts. An intake in that gap dispatched it a second time
  (harness #44, 32 seconds later). Intake now leaves out items whose run is
  already queued or going in Actions, as the rollup does.

Schemas: unchanged.

## v0.6.0 (2026-12-03)

The two breakdowns on every factory PR, `technical.md` and `conceptual.md`,
are now written for someone who has never opened the codebase, and checked.

- One standard for every role that writes them: the briefer, and the builder,
  hardener and setup agent when there is no briefing. `bsf report guide`
  prints it. It asks for the ground-up order (the problem in plain words, the
  idea, a step-by-step walk through one real example, what was decided
  against, what to watch for), plain words before code names, and short
  sentences.
- `bsf report breakdown-check` checks the sections and their order, the
  length, that every changed file is explained, and the sentence lengths.
  Before, only the briefer was checked, so a builder's or setup agent's two
  lines could reach the PR as "the conceptual breakdown".
- A briefing that falls short is written again: only the briefer runs, given
  the check's own list as its instructions, at most 3 times. The setup
  writer's breakdowns get 3 retries of their own inside `bsf setup submit`,
  which never cost the round. Whatever still falls short after that is listed
  on the PR, as before.
- The builder's and hardener's agents can now run the trusted `bsf` (staged
  at `/tmp/gh-aw/agent/bsf/bin`), which their prompts call for the guide and
  the check.

## v0.5.0 (2026-12-03)

Product work flows end to end again. A request now gets past brainstorm. A
verifier's rejection reaches the PR and the builder even when a later step
crashes. A correct PR no longer shows a red or never-ending factory check
for a step its pipeline did not plan.

- Role runtime contract. Each prompt that runs `bsf` runs it from
  `/tmp/gh-aw/agent/bsf/bin/bsf`, which a pre-agent step stages from the
  trusted runner. Each variable a prompt's commands expand is passed through
  `engine.env`. A test reads every role's prompt and compiled lock and fails
  on any gap. That covers the brainstorm role, which could not run `bsf` or
  see `WORK_ITEM`, so every request stopped at its first question. It also
  covers the briefer, spec and setup prompts. The agent's `work-item.json`
  gains `source` (`kind`, `issue`, `author`).
- An agent that reports it cannot finish (gh-aw's `report_incomplete` or
  `report_missing_tool`) is recorded in its own words by
  `bsf run record-incomplete`. The stop message on the issue quotes it,
  rather than "the run ended before the build" under "Failing checks".
- `DataRef.commit` drops a delete of a path its base tree does not hold.
  GitHub's 422 (`BadObjectState`) for such a delete crashed `bsf run decide`
  after a verdict.
- `bsf gates record --pr N` posts the verifier's rejection on the PR, once
  per commit, before any bookkeeping. `bsf run decide` retries its writes on
  passing faults. When it still fails, the PR names the step and the error;
  the scheduled sweep does the same for each handoff it acts on.
- `factory/pr-report` follows the run plan. It waits, in progress, while
  the gates and the verifier have not finished. It asks only for reports
  from planned roles. It calls a planned role that left no report a crashed
  step. It counts the linked boot as a setup or amendment PR's proof. The
  hardener now stores its own report. The sweep judges a report again if it
  has waited past the gates' deadline.
- `factory/policy` reads `enforcement.branch_protection` as setup recorded
  it, so a check that cannot be required finishes as neutral. A sandbox
  amendment is judged by the same landing rules that merge it.
- Prompts: the builder exercises each changed file in the tool that
  consumes it. The builder and verifier are strongly encouraged to record a
  video of the change working; no check requires one. Vendor names are gone
  from the default prompts.
- `scripts/compile-roles.mjs` compiles the role locks locally, as CI does,
  with LF output on Windows too.

The sandbox is open by default, proof video plays everywhere, and setup
works the same on every platform.

- Every factory check knows the PR's pipeline (product work, hardening,
  gardening, sandbox amendment, definition, settings). A check that does not
  apply concludes neutral, and none stays pending without saying what it
  waits on. Amendment PRs carry the `factory:sandbox` label.
- Open network (`sandbox.open_network`, default on): the browser the
  walkthrough, builder and verifier drive runs on the runner beside the app
  (`bsf browser serve`), with the runner's open network and loopback. There
  are no hosts to collect; the allow-list, egress collection and the
  walkthrough's refused-host rule apply only when the owner turns it off.
- One sandbox model: the env scan counts what the recipe supplies, recipe
  values can name `{{service.<name>.url}}` and `{{app.url}}`, ports are
  forwarded by service name, the command cache verifies writes outside the
  workspace, and `seed` is split from a run-once `warm_up`.
- Amendments say in one line what they change, close themselves as no
  longer needed (`factory:not-needed`) when main already boots, and follow
  two settings: `sandbox.amendments_auto_merge` and `sandbox.secrets_guard`.
  Mining skips setup's own commits.
- Video proof: every role that records installs ffmpeg
  (`bsf media ensure-ffmpeg`, a checksummed static build when apt fails), so
  recordings are always encoded small. The builder, verifier, hardener and
  walkthrough prompts ask for a recording first; no check requires one. The
  dashboard plays proof video and images wherever proof appears, renders
  `<details>`, `<sub>`, `<sup>`, `<kbd>` and images in factory text, shows
  each running work item as a card, and gains a Sandbox section with
  approve and close actions.
- Setup judges each journey against its own text; the backend fidelity audit
  is reported beside the verdict. The walkthrough is given the last boot's
  verdict on each journey and has to explain a flip. The progress breaker
  counts more journeys passing, or a fixed failing stage, as progress.
- A configured checker that cannot run fails the static gate. The gates
  install a pinned semgrep for a repo with semgrep rules. The packs store
  complete semgrep rules, and `bsf rules prove [--tool T]` proves every
  installed rule on its own examples into `.factory/guardrails/proofs.json`.
  Mined corrections are a later pass, not part of the install.
- Windows: `.cmd` launchers start with their arguments quoted, not through a
  bare shell. Installs mark the workflow files LF in `.gitattributes` and
  ship gh-aw's `actions-lock.json`. `bsf retry N` and `bsf comment N` post
  through the API, so no shell rewrites a leading `/`. CI runs on Windows.
- `bsf setup next` keeps saying `SETUP_COMPLETE` after setup finishes
  (`bsf setup reset` starts over), and its last gate names the question to
  ask. `bsf mine-corrections` merges by default and will not drop decided
  candidates without `--force`. `python -m pytest` is not a thinner slice.
  A local boot ignores bsf's own records and names the command that commits
  the rest. `--until` suggests the nearest stage. A local `bsf audit` lists
  what only Actions can check apart. A failed gate prints its output's tail
  to the job log.
- The walkthrough keeps the end of the app's own log beside its report
  (`bsf sandbox app-log`), with the sandbox's secret values replaced, so a
  server error the page saw can be traced from the boot's files.
- A walkthrough journey that depends on something the recipe declares under
  `capabilities.not_exercised` is stopped before that point and reported as
  `"not_exercised"`, not failed. The gate accepts only a `what` the manifest
  declares, and still fails a walkthrough in which no journey passed.

- `bsf uninstall` now also removes what setup left outside the factory's own
  folders: the `bsf-command-cache-*` Actions caches, the factory's settings in
  `.playwright/cli.config.json` (the file goes when nothing else is in it), and
  gh-aw's `.github/aw/actions-lock.json` and `.gitattributes` lock-file line
  when the repository has no gh-aw workflows of its own.

## v0.4.0 (2026-12-02)

Schemas: reads `*/1`, writes `*/1`. `sandbox.json` gains the optional
`egress_refused`, and `trial.json` gains `phases`, `attempts`, `unstable`,
`healed` and `sign_in.diagnosis`. All are additive.

Setting up the sandbox takes fewer and shorter boots. On the test repo, the
walkthrough's sandbox start went from about 4 minutes to 23 seconds, a role
run skipped install and build, and a full setup passed on its first boot.

- Command cache. A step whose command and files are unchanged is skipped,
  and its outputs are restored, including links and empty folders. Every
  restore is checked. A broken restore is healed in the same trial, and a
  cache problem never changes a trial's outcome. Stage 2 and the role runs
  restore Stage 1's cache. The cache folder is never committed.
- Trial. It keeps going past a failure and tries a failing step a second
  time. It names where every second went (`phases`) and takes
  `--until STAGE` for a quick retry after a recipe-only change.
- Services. A service without a `ready_command` is ready only when a real
  listener holds a connection open, not when Docker's port proxy accepts one.
- Sign-in. A failed sign-in arrives with what the browser saw
  (`sign_in.diagnosis`: status, final URL, title, text and a screenshot).
  `bsf sandbox browser session` mints cookies from a few lines, and
  screenshots use the Chrome already on the runner.
- Walkthrough. The gate is computed from the recorded `requests.jsonl` and
  the firewall's `audit.jsonl`, not from lists the agent types. The agent
  accounts for each item with an `accounted` line, and can check its report
  with `walkthrough-check --draft` and `--template`. The walkthrough's
  browser no longer calls Google's autofill service on every form.
  `bsf sandbox egress` lists the hosts the firewall refused.
- `bsf setup boot` runs a boot from the person's machine. It dispatches,
  waits, downloads to `.factory/setup/boots/<run>/` and records the boot. A
  progress breaker says to change approach after three boots that get no
  further.
- Also since v0.3.0 (#102 to #119): local-first setup, the Stage 2
  journey walkthrough, the verifier's findings going back to the builder, a
  briefer role that writes the review package, run records with cost, and
  dashboard fixes.

## v0.3.0 (2026-11-29)

Schemas: reads `*/1`, writes `*/1`.

What is in the skill is now readable, and a few things it does on a person's computer are safer: the runner is plain files in the skill, the correction hook covers every agent that `bsf mine` reads and is asked about up front, and uninstall saves what git never tracked before deleting it.

- The skill now ships the runner as plain files (`skill/runner/bsf.mjs`, `schema/`, `vendor/`) instead of `runner.tgz`, so what it installs can be read in the skill. The installer packs them into `.factory/bin/runner.tgz` in the repository, as before, and refuses a copy that does not match `VERSION`. `VERSION` and the runner pin now carry a digest of the runner's files, not of the archive, so an archive packed on any machine verifies. Upgrading an existing install: re-run the skill's install; the old pin workflow would copy the plain files into `.factory/bin`, which still runs but puts JavaScript in the tree, and re-running replaces it with the archive.
- The setup trial workflow no longer takes `FACTORY_SANDBOX_ENV`: the commands in an agent-written manifest run with no repository secret.
- `bsf uninstall --apply` now copies the files in `.factory/` that git never
  tracked into one `.tgz` outside the repository before it deletes the
  folder, and prints where. If the copy fails, nothing is deleted.
- The correction hook now works for every agent whose past sessions
  `bsf mine` reads: Claude Code, Cursor, Pi, Kilo Code and Hermes Agent
  (`bsf local-hook --install` finds the ones on the computer;
  `--detect`, `--agent NAME` and `--uninstall` are new). It is asked as a
  second question at the start of setup, next to the merge question, and is
  off unless the person says yes. Each hook returns at once (the factory is
  told by a separate process), acts only in the folders the person turned it
  on for, and `bsf uninstall` removes only its own entry from each agent.

- `bsf uninstall` now also removes the `assessment.md` and `assessment.json`
  setup leaves at the repository root (only when they still have the
  factory's own headings), the `factory-setup-agent` and `agentic-workflows`
  labels (the second stays when the repository has gh-aw workflows of its
  own), and the factory's extra git worktrees (never forced: one with
  uncommitted work is kept and named).

## v0.2.0 (2026-11-29)

Schemas: reads `*/1`, writes `*/1`.

The first release a person can install with `npx skills add ChampPhil/build-software-factory -g`. The runner moves from 0.1.1 to 0.2.0 so the tag, the packed runner and the version `bsf --version` prints agree.

### Changed

- **The skill installs with one command, and no clone.** `npx skills add ChampPhil/build-software-factory -g` now gives a working skill. The installer used to read `templates/` and `rules/` from the repository root, which that command does not copy, so an installed skill failed on its first script. The skill now carries them in `skill/assets` (written by `npm run bundle:skill`, held in step with the sources by CI), and the installer reads only from inside the skill folder. CI installs the skill with the real `skills` CLI and runs the installer from the copy.
- **The landing page's "Set it up" shows the command.** Both buttons open a dialog with the install command and the sentence to say to the agent, each with a copy button, instead of linking to the repository. A factory with no data shows the same two steps. The README and Setup doc no longer ask anyone to clone the repository or link a folder.

### Fixed

- **A journey check cannot name an inert dependency or a probe with no path.** The boot never requests an inert stand-in, so a recipe that used one as the proof a journey was clicked was saved and then failed the boot with an empty path. That recipe is refused before it is saved. A failed probe with no path is reported as "(no path was requested)".

- **A second install replaces the runner on Windows.** The owned-file check joined a path with a forward slash. On Windows that never matched `.factory/bin`, so an upgrade left the previous runner in the checkout. The journey writer then kept running the old scan.

- **A listen port does not hold the writer.** `process.env.PORT` is the port the host assigns, and apps read it with a fallback. The settings scan treated it as a missing credential, so the journey and rules writers were skipped and the recipe never started. PORT is now on the built-in skip list, with PATH and NODE_ENV.

- **A vendor login page is read before the server is stopped.** The boot used to fetch the page after it had already killed the process. On a fast runner that fetch lost the race, so a Clerk or Google login box was counted as a rendered screen. The page is read while the server is still answering.
- **A failed install does not start the app.** A docker image that would not pull, or an install command that exited non-zero, still spawned `commands.run`, so the writer spent the next round on `next start` with no `.next` instead of the install miss. The listen is skipped unless install and build succeeded; a red test suite still starts the server.
- **A leftover "Setup stopped" issue does not end a new setup.** Uninstall leaves issues in the repository. The progress watch used to treat any open issue with that title as this run stopping, so a previous setup's issue made the watch exit while a recipe retry was still in flight. It now only counts an issue opened at or after the run that just finished.
- **Saving a writer round no longer waits on budget settle.** Finish needed the nested settle workflow. When that job never got a runner, GitHub marked finish failed without running it, and a valid recipe (already uploaded as `setup-round-1`) was thrown away. Finish now needs only the writer; an unsettled hold is still charged by the four-hour rollup.

- **The settings scan honors `.gitignore` and skips non-code extensions**, instead of walking every file and special-casing product folders. It lists directories with `withFileTypes`. The env screen prints `Scanning the repo for settings…` before any work, and a second overlapping copy of the screen for the same checkout exits instead of scanning again. Setup runs the screen once unless they changed a local env file.

- **Each setup workflow step is one runner command**, so the chain can be tested without a model or GitHub. A fixture walk feeds the writer deliberately bad answers (a broken shape, a dropped journey, a pasted password, a missed boot) and checks that the full reason is recorded, the step starts again, and a good round still opens the pull request. The same walk now runs every setup step against the synthetic status page: ready, a settings hold, both writers, the recipe refusals, a real boot whose probe misses and then hits, an unchanged recipe, one new journey, an amendment, and a stop after the same miss twice or three different misses.
- **Model answers that have a fixed shape are JSON, checked against that shape, and retried up to three times.** The journey list, the recipe's journey tests, the survey, and the classifier labels are filled into a written-down shape. Markdown is written by the program from the accepted JSON. An answer that still fails after three tries fails the step, and the shape errors are the reason.
- **A setup failure keeps its full reason.** The retry is given that reason. "The same failure twice" compares the real reasons, not a fixed sentence. Three failures in a row of one step also stops.
- **Every job that mints the GitHub App token, or that starts a model, checks credentials first** and names what is missing, instead of dying later on `Input required and not supplied: app-id`.
- **`bsf env apply` exits 0 after it saves the choices.** Names just marked to use count as present. A remaining wait is printed as information; queued jobs start only when nothing is waiting. The decide job no longer fails with "40 settings are waiting" after a successful save.
- **`bsf setup status` prints the current step, the last failure with its full reason, and what setup is waiting on.**

- **The factory's own tests run again.** Two unused imports failed the lint step, which skipped the test step on every merge for a day, and the tests drifted behind the code with nobody seeing it. The lint errors are gone, the tests match what the factory says and does, and `main` now refuses a merge whose checks have not passed.
- **Update mode says what it found again.** `bsf mine-corrections --merge-into` stopped printing how many candidates were new, already pending, or already decided. It prints that line again.
- **The setup workflow is valid again.** It read a secret in a job-level condition, which GitHub does not allow, so the whole file was rejected and setup could not start.
- **Setup does not start the settings check when the App is not installed.** The readiness check was looking at an empty checkout, and the job token cannot list Actions secrets, so a missing App id or model key looked fine and the next job died asking for `app-id`. The check now reads the fetched factory and treats an empty App id, App private key, or model key as not ready. The values themselves are never written into the script.
- **A recipe that drops a journey is refused, with the missing names as the reason.** The recipe step has to fill one entry per saved journey. Dropping one used to be patched over by restoring the heading and saving anyway; the writer now gets the shape error and tries again.
- **The prose cap fails growth, not a file that was already long.** Always-loaded conventions are still capped at 16 KiB, because every run reads them. The static check now fails only when a change made one of those files larger and left it over the cap. A file the owners already wrote, left untouched, passes, and setup is no longer told to split it.
- **One issue is one hardening item.** The "Harden this" form applies its label when it opens the issue, so GitHub sends `opened` and `labeled` together and intake made a work item for each: two cards on the dashboard, two hardening runs. Intake now counts the items it has just made as open for the events after them in the same batch, and an issue that already has hardening work does not get a second item from the label.
- **An issue waiting for a maintainer no longer says "queued".** Issues from people the factory does not trust get `factory:awaiting-maintainer` instead of `factory:queued`; accepting the issue swaps it for `factory:queued`, and a run starting removes both.

### Added

- **The conversation happens in seconds instead of minutes.** A brainstorm turn was a whole workflow run — a comment woke intake, intake requeued the item, a role started from scratch and built a sandbox it never used in order to ask one question. Three to five minutes a turn, which is correspondence rather than conversation. One job now stays alive for the whole exchange: the agent asks with `bsf brainstorm say`, blocks on `bsf brainstorm wait`, and a turn costs the model call. The conversation is the agent's own session, so a fourth question knows what the first three answers settled without anything being re-read.

  The poll is conditional, which is what makes it affordable. GitHub's guidance is explicit that a conditional request returning 304 does not count against the primary rate limit, so watching an issue every few seconds costs nothing while nothing is happening — only a poll that finds a new comment spends quota, and that is a turn. `x-poll-interval` is obeyed when GitHub sends it.

  It is cheaper as well as faster: Actions bills per job and rounds each one up to a whole minute, so eight turns as eight runs cost dozens of rounded-up minutes where eight turns in one held job cost one rounding. `timeout-minutes` is 25 rather than the 360 default, and `wait` gives up after five minutes of silence — their next comment picks the conversation up where it stopped.

  Both surfaces are the same channel. The dashboard already posts comments on the issue as the signed-in person, so answering there and answering on GitHub are the same act and there is one source of truth; the dashboard shows whether a job is listening, because a reply answered in seconds and a reply that wakes a run are different experiences. A comment on an item whose conversation is being held is deliberately not requeued — the held job answers it, and starting a second conversation would ask the person the same question twice.

  `factory-role-brainstorm` is its own workflow rather than part of triage, for a reason worth keeping: triage starts the sandbox because it reproduces bugs, and that needs `FACTORY_SANDBOX_ENV`. A role whose whole job is talking to somebody should never be handed the app's secrets. It is the one role with a token during the run, because a question posted after the run has ended is not a question — scoped to issues and the factory's own data, and the agent never posts anything itself: it calls `bsf brainstorm say`, which redacts the text, strips `@` mentions and removes the factory's own markers before anything is sent.

- **Every role reads the conventions the repository already keeps for agents.** `AGENTS.md`, `CLAUDE.md`, `CONVENTIONS.md`, `.cursorrules`, `CONTRIBUTING.md`, `STYLEGUIDE.md`, `.claude/skills/` and anything the policy's new `prose.targets` names. Until now a role read `.factory/definition/context/` and nothing else, so a repo whose house style was written down had that file ignored by every build while the factory consulted its own paraphrase, written once at setup and stale ever after. `bsf repo-prose` resolves them on every run — nothing is recorded at setup, so a file added today is read today — and `fundamentals.md` is now for what the setup agent worked out from the code and found written down nowhere. Never anything under `.factory/`, `.github/workflows/` or `.git/`: that is the text that governs the roles.
- **Hardening can write a practice down, as a fourth lever.** Some corrections have no mechanical home — vernacular, register, which of two acceptable patterns a team prefers — and a rule for those is either unwriteable or so crude someone disables it within the week. Hardening may now write one into the repo's own conventions, where every role and every human contributor reads it. It is not equal to a static rule, a verification requirement or a refactor, because it is the only lever that cannot prove itself, so three conditions are gates rather than advice: the PR says why the other three cannot carry it, lists at least two instances under a `## Why a practice` heading (one instance is taste, and taste in a file every run reads is taste the whole repo inherits), and replaces rather than appends. Off unless the policy grants `prose` to hardening, so a factory installed before the lever existed does not start editing `AGENTS.md` on the strength of an upgrade; `harden-context` tells the hardener which it is, so a refused change costs no model time.
- **A budget on always-loaded prose.** `AGENTS.md` and its kind are in every build's and every gardening run's context, so a line there is paid for on every run for as long as the repo exists — and the cheapest thing an agent can do is append one more. The static gate now fails a file over 16 KiB (`prose.budget_bytes`), which forces consolidation instead; files read on demand have no budget. `bsf prose-budget` is the same check on its own.
- **A shared dashboard.** One static site on one domain instead of a copy per repository: sign-in with a link that opens GitHub's token form already filled in, `?repo=owner/name` links, a demo mode on a made-up factory, a note on empty pages that says whether the repository has no factory or has one that has not run yet, and a content security policy so the page can only talk to itself and `api.github.com`. `bsf dashboard-link` prints the link for a repository.
- **Sign in with GitHub.** One button instead of making a token: the person approves the Software Factory GitHub App at GitHub and lands back signed in (state and PKCE, tokens renewed in the background, no scopes beyond what the app was given). If the app is not installed on the repository the page says so, links to the install page and checks again. It runs through a Pages Function on the dashboard's own address (`functions/api/auth`, logic in `worker/src`), so there is no separate Worker to deploy and no cross-origin access; the standalone Worker and its OAuth-app flow are gone. The token form stays under "Use a token instead" and is the only way on a copy of the site without the function. `dashboard/scripts/app-link.ts` prints the GitHub App's registration link, filled in from the same permission list.
- A token with a missing permission is named at sign-in, and a refused action says which permission it needed.
- `npm run e2e` in the dashboard runs the built site in a real browser against a mocked GitHub API.

### Removed

- **The factory's own secret scan.** The scan workflow in this repository, its config, and the `gitleaks` entry in the eight language rule packs. Nothing ever ran the pack entry, and the workflow failed on a made-up key in a test. GitHub already scans every push to a public repository and blocks one that carries a secret.
- **The half-built self-improvement machinery.** `bsf benchmark`, the benchmark task and result schemas, the benchmark provider, the review's route to a definition change and its benchmark gate, the cost-vs-quality chart and the benchmark parts of the dashboard are gone, and `rubrics/definition.yaml` with them: `/practice` runs are no longer scored, and the review skips them. Automatic, measured changes to the factory's own definition are planned for v1.1 and will be redesigned. Kept: `/practice` (manual improvement through the `definition` pipeline), the scorers, the review and its record, and the `review_and_benchmarks` budget key (now labelled "Reviews and practices"). No installed factory exists yet, so nothing needs migrating.

### Changed

- **Line endings are fixed at LF.** `.gitattributes` stores and checks out every text file with LF, so a change made on Windows shows only the lines that changed.
- **One script for the lock hash.** `node scripts/lock-hash.mjs --write` rewrites the prompt fingerprint in a compiled role after a prompt edit; without `--write` it checks. A pull request now has to carry the compiled roles itself: the compile check fails when they differ from what the compiler produces, and nothing is committed to `main` after a merge.
- **One conflict rebuild at a time.** When main moved under several PRs that touch the same file, every one of them was rebuilt at once — against the same main, so each new PR was clean against main and conflicted with its siblings, and the first to merge sent the rest back for another rebuild. Five PRs on one file could cost twenty builder runs. Rebuilds now go out oldest first, one per scan, and every other conflicting PR carries a check saying how many are ahead of it and why. The queue drains itself, because a rebuild that lands is a push to main; `factory-conflicts` also runs when `factory-run` completes, for a rebuild that fails or escalates and so makes no push. No timer: an idle factory runs nothing extra, where an hourly scan would spend a fifth of a month's free Actions minutes finding nothing.
- **A problem the review saw once is watched, not hardened.** Every problem the review found became a guardrail, and a problem can be one scored failure in one run — so a single flaky dependency or odd issue could install a rule that every future change is judged against for years, on the autonomous path where nobody is asked. Twice is now the bar. The sighting is recorded against a stable problem id in the review's `unrouted` list (additive, optional `problem` field), and if the thing is real it recurs and the next review routes it; only the rules that should never have existed are lost.
- **The review's timing.** The first review is never skipped for too few runs: it is due 3 days after the factory's first graded run, if at least one run exists. Later reviews are skipped under 5 runs (was 10). The 50-run early trigger applies to both.
- **Hardening cannot feed itself.** Every review problem routes to hardening, except failures found in hardening runs: those are recorded as `unrouted` in the review record (additive, optional), shown on the Improvement page, and file no new work.

### Fixed

- **`factory/pr-report` no longer fails a PR that has its proof.** A pull request arrived carrying a 19.7 MB recording of the feature working, and the check on it said *"The PR does not show its proof"* — the recording had been dropped for being over an 8 MB encode target, with no ffmpeg on the runner to shrink it, so the single most valuable thing on the PR was gone. Listed beside it, under the heading "What is missing", was `summary line 1 was shortened to fit (282 → 200)`: something the tooling had done successfully. Three changes. **ffmpeg is installed** before a report is stored, when and only when there is a recording to process, so the degradation usually does not happen at all. **A report's notes are kept apart from its failures**: proof that is present and diminished — stored at full size, no preview, a line shortened — is said on the check and never fails it, while the report naming a file nobody wrote still does. And **a recording over the encode target is stored as it was written** up to the 10 MB hard cap, instead of being dropped; that cap was two different numbers in two files, and is now one.
- **You can see what the correction hook sent from your machine.** It read what you type at an agent in your own session and turned it into a work item in a repository, while the local record held sha256 hashes and nothing else — enough to stop the same correction going twice, no use at all for answering "what left my machine" without going and reading that repository's issues. The cache now keeps when, where and what, `bsf local-hook --sent` prints it, and an existing install's hash-only file is still read so its dedupe survives.
- **Mining says whether a correction is about your repository or about the factory.** "Use the api client, not fetch" is this codebase's convention and a guardrail here is right; "the proof is a screenshot of the title page again" is a factory defect, and a local guardrail for it is a private patch for a bug every other factory has. Each mined candidate now carries `target` (additive, optional). Nothing routes on it yet — it is recorded so history need not be re-mined when something does, and so a column of candidates marked `factory` is visible as what it is: a list of bugs somebody is working around.
- The dashboard's GitHub client called the browser's `fetch` as a method of itself, which browsers reject with "Illegal invocation", so a real sign-in could not have worked. The unit tests used a stand-in fetch and never saw it.

- No YAML for users. The Factory page now has a control for every setting a person may change (monthly budget, the three shares, merge-by-itself for each pipeline, cleanup PRs per night, cleanup hour), a list of who can start work, and an Ask the factory box. Saving a setting is one step: the dashboard opens a pull request labelled `factory:settings`, waits for `factory/policy`, and merges it as the signed-in person. The policy check counts that author as the approver only when they hold write access, the PR touches nothing but the settings file and the cleanup workflow's cron line, and every key it moved is on the list with a value the list accepts; anything else still needs a second approval. `bsf settings` shows and changes the same settings for the setup skill, keeping the file's comments. An issue labelled `factory:ask` is kept for the setup skill, with no work item or run. User-facing messages no longer name a file to edit, and a test fails if one does. Also fixed: the dashboard's polling hook re-requested on every render.
- Chief of staff. Each accepted request from a person is routed by one tool-less model call (`models.chief_of_staff`, default `claude-haiku-5-5`, charged to the budget) to product work, hardening or gardening, with a specific goal and a success check the verifier can test; one question at most when it is genuinely unclear. Trust stays deterministic, the request is treated as data, and a failure, a missing `ANTHROPIC_API_KEY` or a paused budget falls back to the old table. The decision and reason are on the work item (`success_check`, `routing`, additive and optional) and in the acknowledgement. People can move a request in one click on the dashboard (recorded, with a mis-route tile), and set standing goals on the Factory page or with `/focus` in a comment (`standing-goals.json`); the spec, gardener and hardener read them as tie-breakers. Role prompts are not rewritten and no role's frontmatter changed.
- Easier kickoff. Four issue forms (Feature, Bug, Harden this, Tidy this) install under `.github/ISSUE_TEMPLATE/`; the harden and tidy forms apply `factory:harden` and `factory:tidy`, and a tidy request goes to gardening. Each form and the dashboard's new **New request** button (on every page) ask for a goal, kept on the work item as `goal` (additive, optional) and used by the spec as the success check. Intake comments on an issue as soon as it has read it: the kind of work, the goal, and how an untrusted author's request gets started. Home has an answer box for the one question triage asks before a run, and shows how long it has waited; a question never times out or escalates. On an empty factory Home offers a first request from `.factory/first-request.json`, which setup writes and phase 7 smoke-tests.
- Automatic hardening from every correction. A trusted person's PR review comment, change request or push to a factory branch, or a correction in a local Claude Code session, becomes a hardening work item at once (no threshold, no label), linked to the corrected run (`human_corrections`, additive). Duplicates fold; comments on hardening or definition PRs are revisions, not corrections. The hardener now chooses among a static rule, a stronger verification requirement, and a refactor, equally, and no longer writes prose context. `bsf local-hook --install` adds the local capture hook to personal settings. Guardrails shows each change with its correction; Home shows candidates with Accept/Reject. The scheduled review's definition route is off until v1.1; `/practice` is unchanged.
- Videos on PRs by default. The verifier records one screen session with a chapter per acceptance check; the runner re-encodes it to a small MP4, makes an animated GIF preview (sped up, not cut, when long), moves the original out of the media ref, and enforces per-clip and per-PR size caps. GitHub cannot play repo-hosted video, so the PR shows the preview linking to the file and the dashboard plays the real one. The spec declares `ui_change` (additive, optional); product work that touches the UI fails the `factory/pr-report` check without a video.
- `bsf doctor` — what is wrong with an installed factory, changing nothing.
  The diagnosis the setup skill's repair mode does before it touches anything.
- `bsf contribute-corrections` — a teammate adds the corrections from their own
  machine. Two steps on purpose: the first writes a file and submits nothing,
  so they can read and prune what would be shared before it goes.
- `bsf consistency` — cross-artifact checks: environment variables against
  `.env.example` in both directions, README commands against the manifest's
  scripts, declared dependencies against the lockfile.
- `bsf migrate` and `bsf schema-surface` — the schema freeze. An additive
  change passes; a breaking one fails and asks for a major bump with a
  migration.
- `bsf dashboard` — serves the dashboard from your own machine, loopback only.
- Data-flow rules (Semgrep taint) in the TypeScript and Python packs.
- Rust, C#, Ruby and polyglot-monorepo fixtures; Rust, C# and Ruby rule packs.
- Human interactions per PR, on the dashboard and in the rollup.
- The Improvement page: review results, scorer pass rates, and cost against
  quality for every configuration benchmarked.
- The repository's own CI: typecheck, lint, tests, the schema surface, and the
  gates run for real against the fixtures.

### Fixed

- Every GitHub API request with a body was sending an empty one.
  `promisify(execFile)` ignores an `input` option, so `gh api --input -` waited
  on a stdin nobody wrote. `reportCheck`, which is how every gate tells GitHub
  its verdict, had never worked.
- A baseline entry was read as a per-file map in two places, so the gardener
  filed items asking an agent to clean files called `count` and `by_file`, and
  never skipped a retired rule.
- The merge queue had its own review mapper writing the wrong field names,
  which silently disabled the stale-approval check where merging is decided.
- Three bare `require()` calls in ESM modules, each of which threw only on the
  code path that reached it.
