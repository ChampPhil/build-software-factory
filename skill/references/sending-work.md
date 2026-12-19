# Sorting the work: here, or the cloud factory

Use this whenever a factory is already installed and the person is working with you on something. The person should never have to remember this. You sort the work, and you only ask when the answer matters.

The idea in one line: thinking happens here, where you know the person's taste; changes to the product's code happen in the factory, where they are built in a sandbox, tested by a second agent, and checked against the guardrails.

---

## 1. Which side is it?

**Do it here, and do not ask.** Nothing about it touches the product's code:
- brainstorming, planning, comparing options, naming things, deciding what to build
- explaining code, reviewing code, answering questions about it
- visual prototypes and mockups, as long as they live outside the product's code (a scratch folder or a throwaway file that is not added to the repository)

**Send it to the factory, and recommend that.** Anything that changes the product's code, even something small: source, tests, dependencies, build or deploy files, or documentation that ships with the product. If you are unsure which side it is on, treat it as a change to the product.

A prototype that the person then wants built into the product is a change to the product. That is the moment to ask.

---

## 2. When the idea is clear, show the plan and ask once

Do not ask in the middle of brainstorming. Wait until the idea has settled into something that could be built, then write a short plan with three parts, in plain words:

1. **Goal:** what the person wants, in one or two sentences.
2. **What changes:** what a user of the product will see or be able to do. Not file names.
3. **How we will know it worked:** two or three things a person could check by using the product.

Show it. Then ask one question with your harness's native question tool:

> **Want me to have your cloud factory build this?**
> - **Yes, send it (Recommended)**
> - **Yes, have two builders race** (two agents each build it, and the better result goes forward; it costs about twice as much)
> - **No, do it here**

Ask once for each piece of work. If they say "No, do it here", do the work here, still follow `.factory/guardrails/GUARDRAILS.md`, and do not ask again about that piece of work. A new, different change later gets its own question. Never push back on a "no", and never send anything on silence: nothing leaves this computer without a yes.

---

## 3. On a yes: send it

Write the plan to a temporary file **outside the repository** (for example in the system temp folder), so nothing extra shows up in the person's working tree. If you talked through decisions worth keeping (what was chosen, what was rejected and why), write a few plain lines of that to a second temporary file. It becomes the first message of the chat, so the cloud agents and the person can see where the idea came from.

```bash
./.factory/bin/bsf send-to-factory \
  --title "<a short name for the work>" \
  --spec-file <path to the plan> \
  --context-file <path to the notes> \
  [--race]
```

- Add `--race` only for "Yes, have two builders race". The notes file is optional. `--spec-file -` reads the plan from standard input.
- It uses the person's own GitHub sign-in (`gh`), so it can do no more than the dashboard's Approve & Start button can. It saves the plan as a chat on the dashboard and starts the factory.
- It refuses a plan that contains a key or token. Take it out and send it again. Never put a secret in a plan.
- Sending the same title twice while the first is still open does not queue it again. It just prints the link.

It prints a link. Give it to the person in one or two plain sentences, for example: "Sent. It is building in the cloud now, and you will get a pull request with screenshots to review. You can watch it here: <link>. Nothing else is needed from you." Do not explain how it works.

If it fails, say the real cause in plain words and offer to do the work here instead. The usual causes: GitHub is not signed in on this computer (`gh auth login`), the factory is not set up in this folder, or the person's account cannot write to the repository.
