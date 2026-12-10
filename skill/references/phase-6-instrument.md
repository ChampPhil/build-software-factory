# Phase 6 — Instrument

These are your notes. The person does not hear a phase number or a file name.

The Anthropic secret and the GitHub App were done at the start, before the
long job. Do not ask for them again. If the secret is missing, or the app
is not installed on this repository only, that is the one chore, with a
watch. Do not start or follow the long job until both are true. A bootstrap
pull request merging does not count.

Set up everything the factory needs to record itself and measure its work from
the first run.

## 1. The data and media refs

`node ../scripts/init-data-refs.mjs`

They live at `refs/factory/data` and `refs/factory/media`, outside
`refs/heads/`. That is load-bearing: a push to a non-branch ref starts no
`push` workflow, so the factory writing its own records never triggers the
repo's CI, and neither ref clutters the branch list.

The script creates them through the git data API — blobs, tree, a parentless
commit, then the ref — so it needs no clone and no push.

**On a public repo, offer the private data repo here.** It is the only way to
keep session transcripts, because a public repo cannot hold them. If the user
takes it: install the App on that repo too, and add every collaborator with
write access on the main repo as a collaborator on the data repo, or their
session hooks cannot push.

## 2. The GitHub App

Already created and installed at the start, on this repository only. Do not
run `scripts/create-app.mjs` again unless that install is missing. If it is
missing, that is the one chore: create it, then install it on this
repository only. Run the script in the background, put its link in visible
chat text with one question under it, and when they answer, wait until the
script confirms the install. The name
it fills in is Factory plus a short label for the repository. The owner is
not in that label.

The notes below are how that script behaves, for when you do have to run it.

The script prints one localhost link and does not open a browser. Put that
link in the message, with one question under it. They open it and press
Create. Opening it again goes
to the Create page again, and they press Create on one of those tabs. Do
not download the link to check it, and do not start a second copy of the
script while the first is still waiting. After Create, the same tab moves
to the install page. Paste the install link only if they say that tab was
closed.

**One App per account that owns repositories.** A GitHub App can only be
installed on repositories owned by whoever owns the App, so a user with repos
under their own account *and* under an organization needs one App for each.
The script derives the owner from `--repo` and refuses a `--org` that
disagrees, because the failure is otherwise silent: the App is created, looks
correct, and the install page simply does not list the repository, with
nothing saying why.

If the user has already set a factory up elsewhere, do not reuse that App —
check who owns it. Making the first App public would also work and is one
toggle, but it lists the App publicly and widens who can install it, so a
second App is the better default for a personal repository.

The App requests no `workflows` permission — absent, not "none", because a
permission that is not requested cannot be granted. That is what stops the
factory editing `.github/workflows` and so tampering with its own gates. Say
this to the user; it is the reason they can leave it running.

**Optionally, the recompiler App** (`--recompiler`). It holds `contents` and
`workflows` and nothing else, and exists to run `gh aw compile` in Actions when
gh-aw updates. Without it, lock files are updated by re-running this skill.
Offer it; do not insist.

## 3. The model API key

Already set at the start, as the Actions secret `ANTHROPIC_API_KEY`. Confirm
it is in `gh secret list`. Do not ask for it again. If it is missing, surface
that one chore in visible chat text (with the GitHub secret link and name)
and ask one question ("I added the key" or "I need help"). When they answer,
run `node scripts/wait-for.mjs secret ANTHROPIC_API_KEY` in the same turn and
wait until it exits 0. It checks every few seconds. A multi-minute gap is a
failed watch. If the key is already there, say nothing needs doing and ask
nothing.

**Never ask the user for the key, and never accept it if they offer it.** Not
in the conversation, not in a file, not as an argument you pass on. Whatever
you are told about how this conversation is stored, a key pasted into a chat
is in that chat for as long as it exists, and in whatever that chat is backed
up to. On the first live install the agent asked for it in chat and the user
pasted it, which is exactly the failure this paragraph exists to stop. If a
key does end up in the conversation, say so plainly and tell them to revoke it
in the Anthropic Console and issue a new one.

They paste it on GitHub, not in the chat. One of these, and you watch:

- In their own terminal, which keeps it out of this conversation:

  ```
  gh secret set ANTHROPIC_API_KEY --repo <owner/name>
  ```

  It prompts, reads from stdin, and echoes nothing.
- Or in the browser: **Settings → Secrets and variables → Actions → New
  repository secret**. Name it exactly `ANTHROPIC_API_KEY`, paste the key as
  the value, **Add secret**.

Then confirm it landed, which tells you it exists and never shows you a value:

```
gh secret list --repo <owner/name>
```

The watch is what confirms it, once they answer. Do not wait minutes between checks. If
`ANTHROPIC_API_KEY` is not in that list, say which of the two routes they
should try again. Do not offer a third route that involves you holding the key.

Suggest, once, that they make this key in its own Anthropic Console workspace
with a monthly spend limit at or a little above the factory's budget. The
factory's budget already stops before it can be passed; the workspace limit is
Anthropic stopping it too, if anything were ever wrong in the factory.

## 4. Set the budget

`node ../scripts/estimate-spend.mjs --repo <owner/name>`

It reads the repo's last 90 days and says how many runs to expect a month:
product work, nightly gardening and the scheduled reviews. It gives a cost, in
model spend **and** Actions minutes, only from runs the factory has made on
this repo. Before the first run it says "no runs yet": do not put a figure of
your own in its place.

Minutes can bind before dollars: a private Free-plan repo gets 2,000 a month.
Once there are runs to measure, the script says when gardening would overrun
the limit. Show the user that.

The user confirms or changes the budget, the minutes limit and the shares
(default: $35 a month; product 60%, gardening 25%, reviews and benchmarks 15%).

Say what the budget guarantees, in these words or close to them: **the
factory does not spend past it.** Each agent step is given an allowance out of
what its pipeline has left, and is stopped when it has spent it. It is then
charged what it measured. An allowance too small to finish a step stops that
step, and the request says so.

## 5. Scorers

Installed with their rubrics. They first run at the first scheduled review.

## 6. Record the starting point

Current guardrail counts, the coverage floor, and the open issue count go into
`index.json`, so the dashboard shows progress from day one. The counts are
the ones in `baselines.json`. The floor is the coverage the suite measured.
If tests exist and the floor is 0, setup is not finished. An empty counts
file while violations remain means setup is not finished.

## 7. Apply the answer to the hook question

The person was asked once, at the start, whether to add the correction hook to
the coding agents on their computer. Do not ask again, and do not offer it
here. Apply what they said:

- **Yes.** Run `bsf local-hook --install --repo <owner>/<repo>`. With no
  `--agent` it installs for every agent found on this computer (Claude Code,
  Cursor, Pi, Kilo Code, Hermes Agent), each in that agent's own personal
  settings, never in a file the team shares, and only for this folder. Read
  back what it printed and tell them which agents got it. Claude Code's file is
  inside the repository, so the install tells git to keep it out of their
  commits on this computer only (nothing in the repository changes); the other
  agents keep theirs in the person's home folder. They need do nothing. If it says it left a
  settings file alone because it could not read it, say which file and move on.
  If Hermes is one of them, tell them Hermes will ask them to approve the hook
  the first time it runs.
- **No, or no answer.** Install nothing. Say so in one sentence.
- **Public repository.** Nothing is installed; the question was not asked.

It sends only messages that read as corrections, redacts secrets, and refuses
public repositories. Say plainly what leaves their machine if they ask:
`bsf local-hook --sent` shows all of it, and `bsf local-hook --uninstall`
turns it off. If they declined, nothing is lost: PR corrections are still
captured.
## What to watch for

- **Re-running setup must not reset the records.** If the data ref exists,
  leave it alone.
- **Do not store a key the user has not given you.** If a secret already
  exists, confirm rather than overwrite.
