# Using the product through a web page

The setup agent copies this text into `.factory/sandbox/how-to-use.md` when one of the product's ways is a web page. Agents that use the product (the verifier, the builder, the walkthrough) then follow it. Edit the copy to fit the product; keep every step that is true for it.

## Get to the page

- When `/tmp/gh-aw/agent/bsf/app.json` exists, the app runs on the runner. Do not start it and do not source `.factory/sandbox/.runtime.env`. Its `url` is the page to open.
- The app rebuilds by itself after you change a file and answers 502 meanwhile, often for a minute or two. Wait: `for i in $(seq 60); do curl -sf -o /dev/null "<url>/" && break; sleep 5; done`. If it never answers, run the manifest's `build` to see why before you report the app unavailable.
- When `app.json` does not exist, start the app with the manifest's `run` command from a shell that has run `source .factory/sandbox/.runtime.env` (the app gets only those variables).

## Sign in

- When `app.json` has a `session_file`, load it before you open any page that needs a signed-in user: `playwright-cli state-load /tmp/gh-aw/agent/bsf/session.json`.
- Never type into an outside login page. Do not try to get past a CAPTCHA, a second step of sign-in, or a personal account.
- When `session_file` is null, `sign_in_problem` says why. Pages behind sign-in cannot be checked; say so.
- A public page with nobody signed in is not evidence for a journey that needs a signed-in user.

## First check the page really loaded

Do this before anything else, on the first page you open.

- The page's root element exists. It is not blank, not an error screen, and not stuck behind a login wall.
- The console shows no failed loads for the app's own files or for a library from a CDN. A certificate error or a refused host means the sandbox blocked something the page needs.
- No uncaught page error. Look at failed requests (4xx or 5xx) to the app's own files and its own backend, even when the page hides the error behind a fallback.

If the page did not load, stop. Attach no screenshot of the blank page. Report a sandbox problem that names the host or file. A host that is missing is added in `.factory/sandbox/research-domains.txt`.

## Use it

- Click through the journey the way a person would: buttons, links, forms. Reload to see that a saved change came back from the backend. Try the empty case, the error case, a second click and another route to the same screen.
- Check the side effect too: a saved row, a message that was caught, the answer the action wrote.
- To see another setting (a limit set low, a flag on), run `/tmp/gh-aw/agent/bsf/bin/bsf sandbox restart --set NAME=value` (repeat for more; no `--set` restores it). Say which names you set and what the app did, never the values.

## Save proof

- A screenshot of each page the journey touched, at the size a person sees it. Name each file with short lowercase letters, digits and hyphens.
- A short video of the journeys whenever there is anything to watch. Start it before the first step and stop it after the last, before you close the browser:
  `playwright-cli video-start <folder>/recordings/<name>.webm` then `playwright-cli video-stop`.
- Record each file with `bsf evidence add`. For a web page, add `--route "/path"` and `--viewport 390x844`.
