# What to say to the person

These are your notes, except for the blocks marked as messages. The person
does not hear a phase number, a file name, or any name from the factory's own
insides.

## How a message is marked

A block between `<!-- say: name -->` and `<!-- /say -->` is a message you send
the person. It is written as a quote, one `>` at the start of each line. Send
those words. Fill in each `<gap>` from what really happened. Do not add a
sentence, and do not swap a plain word for an internal one.

A test reads every marked block in this skill and fails on the factory's inner
words (names of files, checkers, roles and checks). A quote that is not inside
a marked block fails too. The pitch in `SKILL.md` ("Your first message") is the
one exception: its buzzwords are deliberate, and it is not marked.

If a word the person may not know has to appear, say what they will see in the
same sentence. A pull request is "a proposed change you can read before it
joins your code". Never name a file, a tool or a job. Say what it does.

Every message does three things: what is about to happen, why it matters to
them, and the one thing they can do. When they have nothing to do, say so.

## When each message is sent

| Message | When |
| --- | --- |
| `start-reading` | before reading the repository and its history |
| `session-consent` | before reading any past chat with a coding assistant |
| `start-private-copy` | before designing and booting the private copy |
| `boot-start` | each time a boot is started |
| `boot-failed-app-start`, `boot-failed-sign-in`, `boot-failed-page`, `boot-failed-tests` | each time a boot finds that kind of failure; say the real cause |
| `boot-passed` | when a boot passes |
| `start-guardrails` | before writing any guardrail |
| `guardrail-intro` | right after `start-guardrails`, once |
| `guardrails-built` | when all four kinds are written and proved |
| `clash` | when a rule you would write goes against what the repository's own documents say |
| `estimate` | before making the code comply |
| `money-question` | right after `estimate`, once |
| `start-cleanup` | before the first cleanup change |
| `cleanup-pr` | each time a cleanup change is opened |
| `runtime-broken` | each time the boot finds a runtime check broken |
| `cleanup-done` | when every kind is followed |
| `start-define` | before writing the factory's definition |
| `start-records` | before the records and the budget |
| `start-switch-on` | before the last pull request and the test request |
| `finished` | last, only when nothing is left open |

## Reading

<!-- say: start-reading -->
> I am starting by reading your code and its history. I want to learn how it is
> built, which habits it already follows, and which mistakes people have fixed
> before. I only read. Nothing changes yet, and you do not need to do anything.
<!-- /say -->

<!-- say: session-consent -->
> Past chats with coding assistants hold corrections you made, such as "don't do
> it that way". I can learn from them, so the factory does not repeat those
> mistakes. Below is the list of chats I could read, with the date and first
> line of each. Tell me any I should leave out, and I will read only the rest.
> What I keep from them is the short correction itself, with any secrets removed.
<!-- /say -->

## The private copy

<!-- say: start-private-copy -->
> Next I am building a private copy of your app on GitHub's computers. It lets
> the factory run your app and try things in it, without touching your real data
> or your real accounts. This takes a while. If something goes wrong I will fix
> it and try again. You do not need to do anything.
<!-- /say -->

<!-- say: boot-start -->
> GitHub is now starting your private copy. It installs your app, runs your
> tests, and then opens the app and clicks through its main things the way a
> person would. If something fails I will fix it and start it again.
<!-- /say -->

<!-- say: boot-failed-app-start -->
> The private copy would not start. It stopped at <the step, in everyday words,
> for example "installing the app's packages">. The real reason is: <the cause
> in one sentence>. This is a mistake in how I described your app to the
> factory, not in your code. I am fixing it and starting again.
<!-- /say -->

<!-- say: boot-failed-sign-in -->
> The private copy started, but I could not sign in to it the way a user would.
> Without that I cannot try the parts of your app that need an account. The
> real reason is: <the cause in one sentence>. I am fixing it and starting
> again.
<!-- /say -->

<!-- say: boot-failed-page -->
> The private copy started, but when I clicked through it, <what a person would
> see go wrong, for example "the page for editing an invoice came up blank">.
> The real reason is: <the cause in one sentence>. I am fixing it and clicking
> through again.
<!-- /say -->

<!-- say: boot-failed-tests -->
> Your own tests ran inside the private copy, and <number> of them failed:
> <which ones and what they said, in one sentence>. I am working out whether
> the private copy is missing something your tests need. I will fix it, or tell
> you exactly what I found.
<!-- /say -->

<!-- say: boot-passed -->
> The private copy works. GitHub started your app, ran your tests, and clicked
> through <number> of its main things without trouble. This is the safe place
> where the factory will try changes before they reach your code.
<!-- /say -->

## The guardrails

<!-- say: start-guardrails -->
> Now I am writing down the rules your code must keep. I base them on how your
> code is already written and on what your own documents say. This is the
> biggest part of setup, and it takes a while. I will tell you what I find. You
> do not need to do anything unless I ask you a question.
<!-- /say -->

<!-- say: guardrail-intro -->
> A guardrail is a rule your code must keep, which the factory checks for you.
> There are four ways a rule is kept. Some rules a tool checks every time anyone
> changes the code, and a change that breaks one cannot go in. Some rules are
> facts about how your code works that a program can prove, for example that two
> people signing up at the same moment can never break a limit. Some rules are
> things to try out in the running app every time a part of it changes, for
> example that checkout still works. The last kind are general rules written in
> words, which I read your code against now, and the factory reads it against
> again every night. I am going to write all four kinds.
<!-- /say -->

<!-- say: guardrails-built -->
> I wrote <number> guardrails for your code: <number> that a tool checks on every
> change, <number> that a program proves, <number> to try out in the running app,
> and <number> written in words. I tested every one. A rule that checks code
> must catch a bad example and let a good example through, and each one does.
> <If some are only suggestions: <number> more are suggestions only. They stay
> off until you accept them on the dashboard.>
<!-- /say -->

<!-- say: clash -->
> One of the rules I wanted to write goes against something your own documents
> say. Your documents say: "<their words, quoted>". The rule I wanted says:
> "<the proposed rule, quoted>". The difference is: <one sentence>. I will not
> decide this for you. Which should your code follow: your documents, or the new
> rule?
<!-- /say -->

## Making the code comply

Fill the estimate from what `estimate-spend.mjs --compliance` printed. Leave
out any line it gave no figure for, and never put a figure of your own in its
place. Say money in dollars, next to what it buys.

<!-- say: estimate -->
> Making your code follow every rule is a one-time job with three parts.
> First, tools check your code against the rules a tool can check. This uses
> GitHub's computer time and no money: <number> minutes at the most for the
> proofs, plus a few minutes for the rest.
> Second, I read <number> files against the rules written in words, here in our
> conversation. That costs nothing from the factory's spending limit.
> Third, GitHub opens your private copy up to <number> times to try out your app,
> <number> checks each time. Each time takes at least <number> minutes and costs
> at most <dollars>.
<!-- /say -->

<!-- say: money-question -->
> Making your code follow every rule will use your Anthropic account on GitHub: at most <most the boots can cost> in dollars, which is part of the <monthly limit> you can spend each month. <what is already spent> of it is spent so far. Shall I go ahead, or would you like to change the monthly limit first?
<!-- /say -->

<!-- say: start-cleanup -->
> Now I am changing your code so it follows every rule. I do it in small pull
> requests. A pull request is a proposed change that you can read before it joins
> your code. Each one covers one rule and a few files, so you can read it in a
> few minutes. None of them changes what your app does, except where I tell you.
<!-- /say -->

<!-- say: cleanup-pr -->
> I opened a pull request, a proposed change you can read before it joins your
> code: <link>. It <what it changes, in one sentence, for example "fixes 14 files
> that build web addresses by hand, so they use the one helper the rest of the
> code already uses">. Your app behaves exactly the same afterwards.
> <It joins your code by itself once its checks pass. | Please approve it and
> join it when you have a minute.>
<!-- /say -->

<!-- say: runtime-broken -->
> While trying out your app in the private copy, <what a person would see go
> wrong, for example "pressing Pay on the checkout page showed an error instead
> of the receipt">. One of your rules says <the rule, in plain words>. I am
> fixing it and will try again. <If the fix has two ways with different results:
> I need your decision first. Option one: <what happens>. Option two: <what
> happens>. Which do you want?>
<!-- /say -->

<!-- say: cleanup-done -->
> Your code now follows every rule. Tools found nothing left to fix, I read every
> file against the rules written in words, and the private copy passed every
> try-out. From here the factory keeps it that way.
<!-- /say -->

## Turning it on

<!-- say: start-define -->
> Next I am setting up the factory's helpers: the parts that read your requests,
> write the changes and check them. Nothing runs yet, and you do not need to do
> anything.
<!-- /say -->

<!-- say: start-records -->
> Now I am setting up the factory's memory and its spending limit. The memory is
> where the dashboard gets what it shows. The limit is the most the factory can
> spend each month, and it stops before it reaches it.
<!-- /say -->

<!-- say: start-switch-on -->
> The last step is turning the factory on. I will open one last pull request, a
> proposed change you can read before it joins your code, that adds the
> factory's files, and I will make sure its checks pass. Then I will give the
> factory one small test request, to watch it do a real piece of work from start
> to finish.
<!-- /say -->

<!-- say: finished -->
> Setup is done. Your factory is running.
>
> You can watch it here: <the dashboard address>. It shows what the factory is
> doing, what it has spent, and anything that needs you.
>
> From now on, on its own: tonight the factory checks all of your code against
> every rule and fixes anything that has drifted. In three days it looks over
> the project again for rules that are missing. And whenever you ask for
> something, it works on it.
>
> Nothing the factory builds joins your code until you approve it. Each switch
> that would let it do that by itself is on the dashboard's Factory page, and
> every one is off.
>
> Two things you can write, as a comment on any request or proposed change,
> whenever you like: `/practice` followed by a rule you want kept, and `/retry`
> to hand a request back once you have done what it asked.
>
> Nothing else is waiting on you.
<!-- /say -->
