Text for an issue on the memex project (nicosuave/memex). Not filed yet. Title first, then the body.

---

**Title:** Proposal: add an `origin` field to each message, so callers can tell what the person typed from what the tool injected

**Body:**

### What this is about

memex finds and reads sessions from many coding tools. Each message it returns has a `role`: `user`, `assistant`, `tool_use` or `tool_result`.

For the `user` role, that one word covers two very different things:

1. Text the person actually typed.
2. Text the tool added on its own, under the same role. For example: a summary of an earlier chat when the context ran out, a reminder block, the echo of a command, a "request interrupted" note, or a notice that a background job finished.

Today a caller cannot tell these apart from memex's output. Every caller has to guess, and each tool writes these injected messages differently, so each guess breaks in its own way.

### Why it matters

Anyone who reads past sessions to learn from what the person said (rules they keep repeating, corrections they had to make, their preferences) needs the person's own words and nothing else. If a tool's own summary is mistaken for the person, the result is wrong in a way that is hard to see: the tool's words are treated as if the person had said them.

We hit this with one tool's "This session is being continued from a previous conversation" summary. It is stored under the `user` role. It looks like a person's message, and it is long and full of instructions, so it was counted as the person's words.

### What we are asking for

One new field on each message, next to `role`. Call it `origin`. It says where the text came from. Suggested values:

- `person`: the person typed it.
- `summary`: the tool wrote it to stand in for earlier turns.
- `context`: the tool added it as background (reminders, attached files, rules).
- `notification`: the tool reported an event (a background job ended, a command printed output).
- `command`: the person ran a command of the tool (such as clearing the chat) and the tool echoed it.
- `tool`: output of a tool the agent called.
- `unknown`: memex cannot tell.

The rule that matters most: **when memex is not sure, it says `unknown`, never `person`.** A caller that only wants the person's words then keeps only `origin == "person"`, and it can never be wrong in the unsafe direction.

For a tool that does not mark who wrote a message in its files, `origin` can simply be `unknown` for the `user` role. Nothing breaks. Tools that do mark it (some write a flag on the record, or wrap the person's text in a known tag) get a real value, one tool at a time.

### Prior art

The `agentparse` project (qoop-si/agentparse) already has a per-message origin with categories like human, context, summary, notification, command and tool. It covers only a few tools, but its category list is a good starting point.

### How it would look

The search hit, as documented today, has `machine`, `score`, `ts`, `doc_id`, `record_id`, `project`, `role`, `session_id`, `source`, `source_path`, `snippet` and `matches`. The new field would sit beside `role`:

```json
{ "role": "user", "origin": "person", "source": "claude", "snippet": "..." }
{ "role": "user", "origin": "summary", "source": "claude", "snippet": "..." }
```

Adding a field does not change any existing one, so older callers keep working.

### Offer

We are happy to write the change ourselves as a pull request once you agree with the shape. We would start with the tools whose files carry a clear marker, set everything else to `unknown`, and make `cargo fmt --check` and `cargo clippy -- -D warnings` pass. If you would rather have different names for the values, or a different place for the field, tell us and we will follow.
