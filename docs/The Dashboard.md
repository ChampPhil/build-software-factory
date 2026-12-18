# The Dashboard

The dashboard is the one place to see everything the factory is doing, act on what needs a human, and change how the factory runs. It is a static web app that reads and writes the user's own GitHub repository.

## Users and goals

| User | Comes to the dashboard to | Most-used pages |
| --- | --- | --- |
| **Product engineer** | Ask for work, see where it is, review and approve pull requests by looking at the proof | Chat, Requests, Runs |
| **Factory engineer** | Watch what the factory spends, see which rules guard the code, change how the factory is set up | Spend, Guardrails, Factory |

## Page map

Six pages sit in a top bar. The repository is at the left, a search box opens on `/` or Ctrl-K, and the account menu is at the right. Every page works for one repository at a time.

| Page | Route | Answers |
| --- | --- | --- |
| **Chat** | `/` (also `/chat/`) | What do I want built or changed? Talk to the Chief of Staff, attach files, and agree to what gets built. Older chats sit in a side list, each marked blocked or paused where that is true. |
| **Requests** | `/requests/` and `/request/?id=` | Where is each request? The list has tabs (Open, Needs you, In progress, Merged, Closed, All), a kind filter and a title or number filter. One request opens on its own page, described below. |
| **Runs** | `/runs/` and `/runs/?id=` | What did the factory do, and what did it cost? The list is every run, newest first, with outcome tabs. One run opens on its own page, described below. |
| **Guardrails** | `/guardrails/` | Which rules guard the code, and which are waiting for me? |
| **Spend** | `/spend/` | What does the factory spend, and what did it get for it? |
| **Factory** | `/factory/` | How is it set up, and what is it running on? |

A small badge on **Requests** counts the requests that need the person. A badge on **Guardrails** counts proposed rules. When the factory is holding requests, a link next to the search box says how many, and opens the Requests list on the "Needs you" tab. The Requests rows, that tab and both numbers come from one function, `dashboard/lib/request-rows.ts`, so they cannot disagree. A request that is recorded in more than one place is counted once.

One more screen exists without a tab. `/env/` is where a person gives the sandbox the values its app needs. A request that is held for a missing setting links to it.

**Old addresses.** `/dashboard`, `/live`, `/work`, `/improvement` and `/sessions` are no longer pages. Each shows a short "This page moved" notice and sends the person to the page that now holds that job (`components/moved.tsx`).

| Old address | Now goes to |
| --- | --- |
| `/dashboard` | Spend |
| `/live` | Chat |
| `/work` | Requests |
| `/improvement` | Guardrails |
| `/sessions` | Guardrails |

**Search or do anything.** The search box finds pages, a few Factory sections (Settings, Workflows), "New chat" and every request by title or number.

**Account menu.** It shows the connected repository, lets a person connect another repository or switch between connected ones, picks Auto, Light or Dark, links to the repository on GitHub and signs out. The page footer shows the short commit the page was built from, so a stale deploy is easy to spot.

### Fresh data, instant actions, one proof viewer

- **Every read asks GitHub for fresh data.** GitHub tells browsers they may keep an answer for a minute. The dashboard's one request function (`lib/github.ts`) turns that off for every read. A "did anything change?" check still uses GitHub's cheap not-modified answer.
- **What you do shows at once.** Every button that changes something goes through one function (`act`, in `lib/optimistic.ts`). It marks the result as done on the page straight away, then drops the mark when the factory's own records agree. If the action fails, the mark is taken back and a plain sentence says why. If the factory has not confirmed after ten minutes, a message says it was sent and to check GitHub.
- **Proof is small until you ask.** Screenshots, recordings, logs and documents appear as small previews. Clicking one opens it large in one viewer (`components/proof-viewer.tsx`). Escape closes it. It does not animate for people who ask for less motion.
- **Plain words for old reasons.** A reason the factory stored earlier can be a raw command or a long log. The dashboard shows it through `plainStoredReason` (`shared/src/plain-text.ts`). A normal sentence is shown as written, with markdown marks removed. A command, tool output or anything very long is replaced by one plain sentence, so a raw command and any password in it are never shown.

## Chat

The Chief of Staff conversation. A person types, attaches files (up to 25 MB per message), and the factory answers in the same column. Each message is written to a private ref in the repository and then the chat workflow is started to answer it. The answer streams in with the tools it used folded into one line, such as "Used 3 tools". When the conversation ends in a plan, the person can agree to it, or ask for changes. A request that is paused for a usage limit shows its paused card in the chat too.

**Finished work** shows as one card: a headline that says what happened and what to do ("Done. PR #214 is ready to review."), the title, the pull request, the cost and time, and one line for the checks ("All 4 checks passed", with the single checks one tap away). The summary is shown as text, a few lines first with "Show more". Screenshots and recordings sit side by side as small pictures; logs and notes fold into one "n files" row with their sizes. An open pull request gets **Review the changes**, **Request changes** and **Merge** (merging asks once more); a request that did not finish gets **Try again**.

**Actions from chat.** The Chief of Staff can do what the Requests and Runs pages do, when you ask in plain words: stop a run, drop or retry a request, carry on now instead of waiting for a usage limit, run failed checks again, comment on an issue or pull request (which is also how it answers a question a request is waiting on), ask for changes, approve, and merge. It only proposes them. Your browser does each one with your own GitHub sign-in, so the chat can never do more than those pages let you do. Comments, notes to a running job and change requests go out at once. Stopping, dropping, retrying, running checks again, approving and merging show a card with a button and wait for your tap; merging, dropping and stopping say they cannot be undone. A card shows what happened ("Merged #214") and a failed one offers **Try again**. A comment or a change request is marked, so the same one is never posted twice.

## Requests

### The list

Each row shows the title, the issue and pull request numbers, its state, its kind of work, who asked, and when. A request waiting on a usage limit shows a **Paused** tag and a line such as "Continues around 3 pm" in the person's own time, with a **Continue now** button. A request that is running shows its latest step under the state. When requests are blocked, one bar above the list offers to try them again or drop them.

### One request

`/request/?id=` (or `?issue=` when only a GitHub issue is known) has up to four tabs. Only the tabs that apply are shown.

| Tab | Shows |
| --- | --- |
| **Conversation** | The conversation about the request. It fills the page, and the details move into a side drawer. |
| **Pull request** | The pull request, read and merged here. See below. |
| **Runs** | One card per run, newest first. See "Runs" below. A run that is going is shown at the top with its live feed. |
| **Activity** | What happened, in order: who asked, each run's start and end, and the merge. |

Above the tabs, one box says what the request needs, in plain words: stalled, stuck and waiting, paused, blocked, a sandbox being repaired, queued, or closed as a duplicate. Each has its own button where one makes sense (try again, reply and retry, drop, reopen, close).

A request paused by a usage limit shows **Paused**, one plain sentence about why, and when it carries on in the person's own clock ("continues around 3 pm", "continues tomorrow around 3 pm", or "tries again in about 2 hours" when no time was given). Nothing about it is red, because nothing is wrong. **Continue now** starts the work again at once in resume mode, and the page reads "Resuming…" until the factory's records move on (`components/paused.tsx`, `lib/paused.ts`).

The side panel lists the state, kind of work, priority, labels (add or remove), who asked, when it opened, what it cost, what it is for, how you will know it worked, and buttons to close or reopen the issue and drop the request.

### The Pull request tab

The pull request's own text comes first, drawn as written. Under it:

- If the factory is waiting on something, a note says what, when it ends and since when.
- **Checks** and whether the branch conflicts with `main`.
- **At a glance**: lines added and removed, the branch, who opened it.
- **Files changed**: the diff, with a per-file "viewed" mark and a comment on any line. A line comment is posted as a review comment and read by the factory as a correction.
- The conversation on the pull request. A comment that only repeats proof already shown above is folded.
- A bar at the bottom with **Request changes**, **Approve** and **Merge** (squash, merge commit or rebase).

The factory's own **Agent status** box sits inside the pull request text. It is written as a quote headed "Agent status", and the dashboard colours it by the first words under it (`rehypeAlerts` in `components/prose.tsx`, text from `runner/src/work/pr-body.ts`):

| First words | Colour |
| --- | --- |
| Ready for review | Green (tip) |
| Paused | Blue (note) |
| Action needed | Amber (warning) |
| Anything else, such as "Needs your guidance" | Red (caution) |

GitHub's own alert quotes (`> [!WARNING]` and the like) are drawn as coloured boxes too.

## Runs

**The list.** Every time the factory worked on something: title, outcome, kind, when it started, how long it took and what it cost. Tabs filter by outcome: All, In progress, Opened a PR, Merged, Blocked, Handed to you, Failed, Other. Below the list, **On GitHub Actions** shows the factory's workflow runs. A run that is going can be cancelled, a failed one can have its failed jobs run again, and each has a link to its log.

**One run** (`/runs/?id=`). A run's record is written once, at its end. Until then the page shows the live view. Top to bottom:

1. **Header:** outcome, kind, and the run's id.
2. **What ran:** chips for what really ran. Build and Check appear once the run has at least one try, and a guardrail check appears only if it ran: Code rules, Proved rules, Wording rules. A guardrail that did not run is not shown as "Skipped". When there was more than one try, the heading says how many.
3. **What the agents did:** one section per try (a heading appears only when there were several), and one row per agent: Build, Second build, Check. Each row opens that agent's step-by-step log in a side drawer (`components/run-history.tsx`, `components/trajectory-drawer.tsx`).
4. **Proof:** interactive pieces, pictures, recordings, and logs the run kept. The same page lists **Each try** with what the builder said and what the check found.
5. **What it cost** (or **What it used** on a plan): one row per step, with model and token counts only when they were recorded.
6. **Logs and video on GitHub:** artifacts with their expiry date ("expired" once gone).
7. A side panel: the request it belongs to, outcome, start and end, cost, who did it, and the pull request.

**The step-by-step log drawer** has filters (All, Tools, Thinking, Replies, Usage), "Expand all", and the run's total cost. If no log was saved for the run, it says so.

**Live runs** show a **live feed** (`components/live-feed.tsx`, `lib/live.ts`, `shared/src/live-lines.ts`). It lists the steps the run has taken, newest first, each marked by what it is: a stage, a tool call (with the tool's name), a result (ticked or crossed), the agent's own words, and the agent's thinking summaries. A sentence that is still being written is shown once, growing, not as a pile of repeats. The top line says "Live" and how recently the run reported. If the run has been quiet it says how long, and after ten minutes it says the run may have stalled. A link opens the log on GitHub. When a request's sandbox is being repaired, the steps of that repair are shown on the request in the same way.

## Guardrails

One page for the rules the code must keep. It reads one list, `.factory/guardrails/guardrails.yaml`, from the default branch, and describes each rule by what it does.

- **Waiting for you:** proposed guardrails, with the rule, why, where it applies and where it came from. **Turn it on** asks the Chief of Staff to open a change for you to review.
- **In force:** the active guardrails in four groups: "Checked on every change", "Proven by a checker", "Checked by using the app" and "Rules the code must live by". Each row shows the rule, where it applies, where it came from and how many old cases are left. **Remove** asks the Chief of Staff for a change to review.
- **Old cases to clear:** what `baselines.json` still holds, by rule: how many are left, how many there were when it was recorded, and which files they are in. The factory lowers these numbers itself as it clears them, and a rule that reaches zero leaves the list. When nothing is recorded, the section says "No old cases. Every rule is checked in full." The number can only go down.
- **Coverage** (side panel): how much of the code is tested, the floor a change may not go below, the share its own new lines need, and how many of the allowed test skips are used.

## Spend

What the factory spends, worked out from `state.json` (recent runs and their cost) and `budget.json` (the month's spend, which is what the cap is checked against).

- **The big number** is the last 30 days. On a subscription plan it says **Included**, with the API-equivalent estimate beside it. On a Copilot plan it says "Copilot credits". Only on an API key does it show dollars. Runs, merged pull requests and average duration are under it.
- **This month:** a bar of spend against the monthly budget. It appears only on API-key plans, because only there is the cost real money. When the cap is reached it says agent steps stop before they could pass it.
- **Day by day:** a bar per day and a running-total line. On a plan the bars are labelled as estimates and nothing is charged.
- **Recent runs by cost:** the ten costliest runs. Each links to its run, or to its request when it is still going.

The same rule is used on every page that shows a cost (`formatCost` and `costWords` in `lib/view.ts`): "Included" on a subscription, "Copilot credits" on credits, dollars on an API key.

## Factory

How the factory runs here. A side list jumps to six sections.

| Section | Shows | Can change |
| --- | --- | --- |
| **Settings** | The connected harness (read-only), then the settings below, then a browser-notifications switch | Change any setting, then Save |
| **Workflows** | The workflows the factory installed, with their last run | Run now (only the scheduled maintenance workflow can start by hand), Re-run failed jobs, Cancel |
| **People** | Everyone with write access and their role | Nothing here. A link opens GitHub's access page |
| **Health** | Problems the factory reported about itself (repeats are grouped), whether scheduled maintenance is active, strict or advisory mode, and when the state last updated | Close one problem, or Close all in a group |
| **Installation** | Whether the factory is set up, and where its records are kept | Nothing. It names the uninstall command |
| **Ask for a change** | A box for a change no control covers, in the person's own words | Files an issue labelled `factory:ask` |

**The settings a person may change** are a fixed list (`dashboard/lib/settings.json`). Each range comes from the factory's own schema, so a value the factory would refuse is refused here first.

| Group | Setting |
| --- | --- |
| Budget | Monthly budget; Budget per request; Product work's grace over budget (a percent) |
| Merge by itself | Product work; Gardening; Hardening; A factory-definition change; A conflict fix |
| Cleanup | Cleanup time: the hour (UTC) the nightly cleanup starts |
| Models | Chief of Staff model; Builder model; Verifier model; Prose guardrail model |

Saving is one step. The dashboard opens a pull request with the change and merges it with the signed-in person's own token, so every change is a commit with their name on it. See "Write actions" below.

**An upgrade waiting for you.** When a release changes workflow files, the factory upgrades everything else by itself. GitHub does not let the factory's app edit workflow files, so the dashboard shows one banner with an **Update** button that finishes it with your own sign-in.

## Data access and auth

The browser talks to GitHub directly with the user's own access. No data passes through any maintainer server.

**Sign-in**

1. **Sign in with GitHub (the main way).** One button. The sign-in page asks for the repository (a link from setup already fills it in), sends the person to GitHub to approve the Software Factory app, and they land back signed in. It is a GitHub App, not an OAuth app. Its token has no scopes. It can use only what the app was given (the list in `lib/permissions.ts`), only on repositories the app is installed on, and only what the person themselves can do there. If the app is not installed on the repository yet, the page says so, links to the install page and checks again. The token lasts 8 hours and is renewed in the background with a refresh token. It is kept in every tab until the browser quits or, if "Remember on this device" is ticked, on the device.
2. **A token made from a link (the other way).** Shown under "Or use a token" (the heading reads "Sign in with a token" on a copy of the site that has no sign-in function), and the only way on a copy of the site that has no sign-in function. It opens GitHub's own token form with the permissions already chosen. The person picks the repository, presses Generate token and pastes it back. Either way the session is checked before it is stored: each read permission is probed and any missing one is named, instead of surfacing later as a 404.

**The sign-in function.** GitHub's token exchange needs the app's client secret, and a static page cannot hold one. A Cloudflare Pages Function on the dashboard's own address does it (`functions/api/auth/[[route]].ts`, logic in `worker/src/index.ts`). It stores nothing. Because it is the same origin as the page, there is no cross-origin access to allow. `GET /api/auth/config` says whether the button should exist, `/start` builds GitHub's address, and `/exchange` and `/refresh` trade a code or a refresh token for a token. The last two refuse any request whose `Origin` is not the site itself. Every response is `no-store`.

**What the dashboard reads.** The factory keeps its records on hidden refs of the user's own repository. The queue and the figures on every page are worked out in the browser from one file, `state.json`.

| Data | Source | Refresh |
| --- | --- | --- |
| The factory's state: open requests, recent runs, metrics, pending upgrade | `state.json` on `refs/factory/data` | Every 10 s |
| Has anything changed? | The data ref's tag (a cheap not-modified answer when nothing moved) | Every 15 s, every 5 s while something you did is waiting to be confirmed |
| Runs that are going | `status.json` on each `refs/factory/live/<run-id>` ref (the list of refs, then only the ones that moved) | Every 3 s; one open run every 1.5 to 4 s |
| One finished run | `runs/<id>.json` | On open, then every 60 s |
| One request's record | `items/<id>.json` | Every 30 to 60 s |
| A request's conversation and a chat | `brainstorms/<id>.json`, `chats/<id>.json` | Every 5 s |
| The month's spend | `budget.json` | Every 60 s |
| Proof, recordings, step-by-step logs | `refs/factory/media`, as raw bytes | On open |
| Pull requests and issues | Pulls and issues APIs | Every 30 s |
| One pull request, its checks and files | Pulls and checks APIs | Every 30 s (the diff every 2 min) |
| Comments on a request's issue | Issues API | Every 2 s while the factory is writing, otherwise every 20 s |
| Workflows and their runs | Actions API | Every 30 s |
| Settings and guardrails | `.factory/definition/factory.yaml`, `.factory/guardrails/` on the default branch | Every 2 min (guardrails every 60 s) |
| Who has write access | Collaborators API | Every 5 min |

**Staying under rate limits.** The dashboard asks only while the tab is visible. A hidden tab asks once and stops. A record that is not there is asked for less and less often: after 3 s, then 10 s, then 30 s, then once a minute (`lib/poller.ts`). A record that is known to be finished is not asked for again, and the first good answer puts the normal pace back. The list of live refs and the issue comments use GitHub's not-modified answer, which does not count against the rate limit.

## Write actions

Every change the dashboard makes is a normal GitHub action taken as the signed-in user, so it is recorded and attributable. Where the factory has to act on a request, the dashboard writes a small envelope to a private ref (`refs/factory/inbox/<id>`) and starts the factory's chat workflow, which reads it.

| Action | What the dashboard does on GitHub |
| --- | --- |
| Send a chat message | Writes an inbox envelope, uploads attachments to the media ref, starts the chat workflow |
| Approve a plan, apply an edit | Writes an inbox envelope and starts the chat workflow in that mode |
| Approve / request changes on a pull request | Submits a pull request review as the user |
| Comment on a line | Posts a review comment on that line |
| Merge or close a pull request | Merges (squash, merge commit or rebase) or closes it |
| Answer, give guidance | Posts a comment on the issue or pull request |
| Retry or start a request | Starts the work workflow on it |
| Continue now (a paused request) | Starts the work workflow on it in resume mode |
| Drop a request | Writes an inbox envelope and starts the chat workflow in drop mode |
| Add or remove a label; close or reopen an issue; close a problem on the Factory page | Calls the issues API |
| Turn on or remove a guardrail | Asks the Chief of Staff, through an inbox envelope and a chat turn, to open a change |
| Change a setting | Opens a pull request, waits for the factory's checks, merges it, deletes the branch (see below) |
| Ask for a change | Creates an issue labelled `factory:ask` |
| Run now | Starts the scheduled maintenance workflow |
| Re-run failed jobs, cancel a run | Calls the Actions API |
| Finish a workflow upgrade | Opens a pull request on the factory's upgrade branch with the released workflow files, waits for the checks and merges it |
| Save the sandbox environment file | Seals the file in the browser with GitHub's public key and stores it as the repository secret `FACTORY_SANDBOX_ENV`. The plain file never leaves the tab |

**Settings pull requests.** The dashboard creates a branch, edits the settings file where each value stands (so comments and order are kept), and for the cleanup hour also edits the one schedule line of the maintenance workflow. It opens a pull request labelled `factory:settings`. It then waits up to two minutes for the factory's two checks, the policy check and Factory-Clear, that finished after the label was added. When both pass it squash-merges the pull request and deletes the branch. Otherwise it leaves the pull request open and says why: a check failed, the checks have not finished, or GitHub wants a review or the merge queue. On a repository whose plan cannot require checks, it opens the pull request, says that the person merges it, and offers a **Merge it** button. The token needs write access to contents and pull requests, and to workflows when the cleanup time changes. A missing permission is reported in words, not as a status code.

## Design direction

The page is written, not tiled: it answers its questions in sentences.

- **Two voices.** Schibsted Grotesk for the interface, and Newsreader for the factory's own words, so a person can tell the two apart at a glance. Both are bundled from npm.
- **Status carries the color.** One blue for what is yours to do, green for done, red for stuck. A pause is never red, because nothing is wrong. Everything else is ink on paper.
- **The conversation is the page.** While a request is being talked through, the chat takes the page's full width, with details in a drawer.
- **Everything in place.** Merge, request changes, answer, retry, drop, continue, turn on a rule, change a setting: each is a button where the thing is, says what it did, and does not send the person to GitHub to press it.
- **Light, dark and phone,** following the system or the person's choice in the account menu.
- **A phone-layout check runs on every change.** `dashboard/e2e/phone-layout.mjs` opens every page at three phone widths (360, 390 and 412), in light and dark, filled with deliberately awkward made-up text (`lib/demo-hostile.ts`: very long words, a command as a reason, a path forty folders deep, long lists). It fails when a page scrolls sideways, has something wider than the screen that is not meant to scroll, cuts text off with no way to read it, holds a tall box with only a few words, or squeezes words into a column narrower than 8rem. CI runs it after the main browser check (`check-site.mjs`) on every change (`.github/workflows/ci.yml`).

## One shared site

The dashboard is published once, not per repository. It is a static export served from Cloudflare Pages on one domain. Every person opens that address, signs in and picks their repository. Nothing is hosted in a user's repository, so a private repository on a free plan works, and a dashboard fix reaches everyone on the next push to the default branch.

**Cloudflare Pages settings** (Git integration with this repository, so Cloudflare builds it and no Cloudflare token is stored in a repository):

| Setting | Value |
| --- | --- |
| Production branch | `main` |
| Root directory | the repository root (leave blank) |
| Build command | `npm ci && npm -w @bsf/dashboard run build` |
| Build output directory | `dashboard/out` |
| Node version | 22 (the `.node-version` file at the root sets it) |

**Setting up "Sign in with GitHub".** Once per deployment, by the person who runs the site:

1. Open the registration link for your address: `cd dashboard && npx tsx scripts/app-link.ts https://your-domain` (add an organization name as a second argument to register it under an organization). GitHub's form opens with the name, callback address, permissions and no webhook already filled in. Check them and press Create GitHub App.
2. On the app's page, generate a client secret, and note the **Client ID** and the app's **slug** (the last part of `github.com/apps/<slug>`). "Expire user authorization tokens" must stay on.
3. In the Pages project, under Settings, Variables and secrets (Production), add `GITHUB_APP_CLIENT_ID` and `GITHUB_APP_SLUG` as plain values and `GITHUB_APP_CLIENT_SECRET` as a secret, then redeploy. Until all three are set the button does not appear and the token form is the only way in.

It costs nothing beyond the domain. Static pages are free, and the function runs only for a sign-in or a renewal.

**Links.** `?repo=owner/name` pre-fills the repository at sign-in. If a person is already signed in to another repository, the page offers to switch to it. The published address that setup hands out is `https://buildsoftwarefactory.com` (`DEFAULT_DASHBOARD_URL` in `runner/src/work/pr-body.ts`).

**Headers.** `dashboard/public/_headers` sets the content security policy, and a few other headers, on every response. The policy lets the page load and connect only to the places it needs:

| Rule | Allows |
| --- | --- |
| `default-src` | Itself only |
| `script-src` | Itself, the page's own inline scripts (allowed by hash, filled in at build time by `dashboard/scripts/csp-hashes.mjs`), and `https://static.cloudflareinsights.com` |
| `connect-src` | Itself, `https://api.github.com`, and `https://cloudflareinsights.com` |
| `img-src` | Itself, `data:` and `blob:` images, and `https://avatars.githubusercontent.com` |
| `media-src` | Itself and `blob:` |
| `style-src` | Itself and inline styles |
| `font-src` | Itself (fonts are bundled, not loaded from another site) |
| Framing, `<base>`, forms and plugins | Not allowed at all |

The two Cloudflare addresses are Cloudflare's visitor counter (Web Analytics). The host adds its script to every page. The owner chose to keep it, so the policy allows exactly that script and the address it reports to, and nothing else. The other headers send no referrer, forbid framing, turn off camera, microphone, location and payment, and mark everything under `/_next/static/` as cacheable for a year.

The browser enforces what the code already does: the client refuses to send the token to any host other than GitHub's API.

**Demo mode.** The sign-in page has "Look around with a demo", and `?demo` opens it directly. It runs the same pages on a made-up factory through a stand-in for GitHub's API (`lib/demo.ts`). Nothing is requested from GitHub, every write is refused with a sentence saying so, and the stored sign-in is a stand-in, not a credential.

**Empty states.** A repository with no factory is told how to get one. One with a factory and no runs is told what starts the first. Every page explains what it will show. The unit tests and `npm run e2e` (a real browser against a mocked GitHub API, which needs Playwright and Chromium) check that no page shows `undefined`, `NaN` or a raw status code on an empty factory.

## Static-export constraints

The dashboard is a Next.js app built with `output: 'export'` and served as static files from Cloudflare Pages, so it costs nothing to run at any number of users.

- **No server code in the pages:** no server components that fetch data, no API routes, no middleware, no server actions. All data fetching happens in the browser. The only server code is the sign-in function above.
- **Routes known at build time only.** A page for one item reads its id from the query string: `/request/?id=`, `/runs/?id=`. The repository comes from `?repo=owner/name` at sign-in and is remembered per browser.
- **Client data layer:** one request function that adds auth, no-store reads, ETags where they help and rate-limit messages (`lib/github.ts`), and polling hooks that pause when the tab is hidden and slow down for records that are not there (`lib/data.ts`, `lib/poller.ts`).
