"use client";

import { useState } from "react";
import { applyWorkflowUpdate, type UpdateStage } from "@/lib/apply-update";
import { useApp } from "@/components/app";

const WORDS: Readonly<Record<UpdateStage, string>> = {
  reading: "Getting the new files",
  writing: "Saving them",
  checking: "Waiting for the factory's check",
  merging: "Finishing",
};

/**
 * Shown when the factory has upgraded itself except for its workflow files. GitHub lets only a
 * person change those, so one button finishes it with the person's own sign-in.
 */
export function UpdateBanner() {
  const app = useApp();
  const pending = app.factoryState?.state === "ready" ? app.factoryState.data?.workflow_update : undefined;
  const [stage, setStage] = useState<UpdateStage | null>(null);
  const [outcome, setOutcome] = useState<{ readonly text: string; readonly url?: string; readonly bad: boolean } | null>(null);
  const [finished, setFinished] = useState(false);

  if (pending === undefined || finished || app.demo) return null;
  const count = pending.files.length;

  async function run(): Promise<void> {
    if (pending === undefined) return;
    setOutcome(null);
    setStage("reading");
    const r = await applyWorkflowUpdate(app.client, pending, { onStage: setStage });
    setStage(null);
    if (r.status === "done" || r.status === "nothing") {
      setFinished(true);
      app.toast("The factory is up to date.");
      app.bump();
    } else if (r.status === "open") {
      setOutcome({ text: r.reason, url: r.url, bad: false });
    } else {
      setOutcome({ text: r.message, bad: true });
    }
  }

  return (
    <div className="notes" data-testid="update-banner">
      <p className="note" role="status">
        <span>
          <b>The factory has a new version.</b> It has already updated itself, except for {count === 1 ? "one file" : `${count} files`} that only you can approve on GitHub.
          {outcome !== null && <> <span className={outcome.bad ? "warn" : undefined}>{outcome.text}</span></>}
        </span>
        <button className="btn small" type="button" disabled={stage !== null} onClick={() => void run()}>
          {stage === null ? (outcome?.bad ? "Try again" : "Update") : `${WORDS[stage]}...`}
        </button>
        {outcome?.url !== undefined && (
          <a className="btn small quiet" href={outcome.url} target="_blank" rel="noreferrer">Open on GitHub</a>
        )}
      </p>
    </div>
  );
}
