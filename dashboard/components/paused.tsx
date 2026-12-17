"use client";

/**
 * A request waiting for a usage limit to reset, drawn the same way on the request page, the Requests list
 * and the chat: one plain sentence, when it carries on in the person's own time, and a button to skip the wait.
 * Nothing here is red: nothing is wrong and nothing is asked of the person.
 */
import type { PausedInfo } from "@bsf/shared";
import { pausedLines } from "@/lib/paused";
import { useApp } from "@/components/app";
import { PauseMark } from "@/components/ui";

const upper = (s: string): string => s.charAt(0).toUpperCase() + s.slice(1);

/** "Continue now": starts the work in resume mode at once. The item reads "Resuming…" until the factory's records move on. */
export function ContinueNow({ id, pipeline, quiet, small, stop }: { id: string; pipeline: string; quiet?: boolean; small?: boolean; stop?: boolean }) {
  const { client, act, held } = useApp();
  const resuming = held(`resume:${id}`);
  return (
    <button
      className={`btn${quiet ? " quiet" : ""}${small ? " small" : ""}`}
      type="button"
      disabled={resuming}
      onClick={(e) => {
        // Inside a row that is a link, pressing the button must not also open the row.
        if (stop === true) { e.preventDefault(); e.stopPropagation(); }
        void act(() => client.resumeRequest(id, pipeline), "Asked the factory to carry on now. It starts again in a moment.", `resume:${id}`);
      }}
    >
      {resuming ? "Resuming…" : "Continue now"}
    </button>
  );
}

export function PausedCard({ id, pipeline, paused, updated_at, inChat }: { id: string; pipeline: string; paused: PausedInfo; updated_at: string; inChat?: boolean }) {
  const { held } = useApp();
  const { sentence, when } = pausedLines({ paused, updated_at }, new Date());
  const resuming = held(`resume:${id}`);
  return (
    <section className={`paused-card${inChat === true ? " in-chat" : ""}`} aria-label="Paused">
      <h2>
        <PauseMark />
        {resuming ? "Resuming…" : "Paused"}
      </h2>
      <p>{sentence}</p>
      <p className="paused-when">{resuming ? "The factory is starting it again." : `${upper(when)}.`}</p>
      <div className="acts">
        <ContinueNow id={id} pipeline={pipeline} small={inChat === true} />
      </div>
    </section>
  );
}
