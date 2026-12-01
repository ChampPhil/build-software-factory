"use client";

/**
 * Purpose:
 *   Compose form for starting factory work from the dashboard (`Feature`, `Bug`, `Harden`, `Tidy`).
 *   Enforces a crisp one-line summary (`TITLE_LIMIT = 80` chars) so lists and titles never overflow,
 *   guides rich detail into the multi-line body, records an optimistic `PendingRequest` on send, and
 *   navigates immediately into the live request conversation (`/request/?issue=N&tab=talk`).
 *
 * Key terms:
 *   - Title limit (`TITLE_LIMIT`): 80-character cap on `#nr-title`, paired with a live counter.
 *   - Immediate handoff: Sending closes any open compose sheet and routes straight to `/request/?issue=N&tab=talk`
 *     where Turn 1 displays the full composed request while the factory opens the conversation.
 *
 * Exports:
 *   - `RequestForm`: Client component rendered in the `+ New request` sheet and on untouched factories.
 */

import { useState } from "react";
import { useRouter } from "next/navigation";
import {
  buildRequest,
  pipelineForKind,
  REQUEST_KINDS,
  TITLE_LIMIT,
  type FirstRequest,
  type RequestKind,
} from "@/lib/request";
import { useApp, explain } from "@/components/app";

/**
 * Renders the dashboard request form and transitions directly into the request's conversation on submit.
 *
 * @param props.initial - Optional pre-filled suggestion (e.g. from `.factory/first-request.json`).
 * @param props.first - Whether this form is rendered inline as the untouched factory's first request card.
 * @param props.onSent - Optional callback invoked with `{ number, url }` once the GitHub issue is created.
 * @param props.onCancel - Optional callback invoked to close a surrounding modal sheet.
 */
export function RequestForm({
  initial,
  first = false,
  onSent,
  onCancel,
}: {
  initial?: (FirstRequest & { kind?: string }) | undefined;
  first?: boolean;
  onSent?: (issue: { number: number; url: string }) => void;
  onCancel?: () => void;
}) {
  const router = useRouter();
  const { client, bump, toast, recordSentRequest } = useApp();
  const startKind = REQUEST_KINDS.some((k) => k.kind === initial?.kind) ? (initial?.kind as RequestKind) : "feature";
  const [kind, setKind] = useState<RequestKind>(startKind);
  const [title, setTitle] = useState(() => (initial?.title ?? "").slice(0, TITLE_LIMIT));
  const [details, setDetails] = useState(initial?.details ?? "");
  const [goal, setGoal] = useState(initial?.goal ?? "");
  const [state, setState] = useState<"idle" | "sending" | { error: string }>("idle");

  const built = buildRequest({ kind, title, details, goal });

  const send = async (): Promise<void> => {
    if (built === null) return;
    setState("sending");
    try {
      const cleanTitle = title.trim().slice(0, TITLE_LIMIT).trim();
      const issue = await client.createIssue(built.title, built.body, built.labels);
      recordSentRequest({
        issue: issue.number,
        url: issue.html_url,
        kind,
        pipeline: pipelineForKind(kind),
        title: cleanTitle,
        details: details.trim(),
        goal: goal.trim(),
        created_at: new Date().toISOString(),
      });
      toast(`Sent as #${issue.number}. Opening the conversation…`);
      bump();
      onSent?.({ number: issue.number, url: issue.html_url });
      onCancel?.();
      router.push(`/request/?issue=${issue.number}&tab=talk`);
    } catch (e) {
      setState({ error: explain(e) });
    }
  };

  return (
    <form
      className={first ? "request-form first" : "request-form"}
      aria-label="New request"
      onSubmit={(e) => {
        e.preventDefault();
        void send();
      }}
    >
      <div className="kinds" role="radiogroup" aria-label="Kind of request">
        {REQUEST_KINDS.map((k) => (
          <label className="kind" key={k.kind}>
            <input type="radio" name="kind" value={k.kind} checked={kind === k.kind} onChange={() => setKind(k.kind)} />
            <span>
              <b>{k.label}</b>
              {k.hint}
            </span>
          </label>
        ))}
      </div>
      <div className="lab-row">
        <label className="lab" htmlFor="nr-title">
          {kind === "bug" ? "What's broken?" : "What do you want?"}
        </label>
        <span className={title.length >= TITLE_LIMIT - 8 ? "char-count near" : "char-count"} aria-live="polite">
          {title.length}/{TITLE_LIMIT}
        </span>
      </div>
      <input
        id="nr-title"
        className="field"
        required
        maxLength={TITLE_LIMIT}
        data-autofocus
        value={title}
        placeholder="Short one-line summary — put full context right below"
        onChange={(e) => setTitle(e.target.value.slice(0, TITLE_LIMIT))}
      />
      <label className="lab" htmlFor="nr-body">
        Anything it should know <span className="opt">optional</span>
      </label>
      <textarea
        id="nr-body"
        className="field"
        rows={4}
        value={details}
        placeholder="All the details, examples, links, where it goes, and what it must not break"
        onChange={(e) => setDetails(e.target.value)}
      />
      <label className="lab" htmlFor="nr-goal">
        How you&rsquo;ll know it worked <span className="opt">optional</span>
      </label>
      <input id="nr-goal" className="field" value={goal} placeholder="For example: the receipt shows the card's last four digits" onChange={(e) => setGoal(e.target.value)} />
      {first && <p className="muted small">Setup suggested this one from your repository. Change it or write your own.</p>}
      {typeof state === "object" && "error" in state && <p className="warn" role="alert">{state.error}</p>}
      <div className="acts">
        <button className="btn go" type="submit" disabled={built === null || state === "sending"}>
          {state === "sending" ? "Sending…" : "Send to the factory"}
        </button>
        {onCancel !== undefined && (
          <button className="btn quiet" type="button" onClick={onCancel}>
            Cancel
          </button>
        )}
        <span className="muted small">Opens the conversation right away and syncs with GitHub.</span>
      </div>
    </form>
  );
}
