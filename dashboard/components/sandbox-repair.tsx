"use client";

/**
 * The fix of a sandbox that would not start, shown on the request that is waiting for it. The same
 * words appear on the request page and in the chat. The steps come from the repair run's live ref,
 * the one every build already writes. Nothing here is red unless the factory gave up.
 */
import Link from "next/link";
import type { LiveLine, WorkItemDoc } from "@bsf/shared";
import { repairView } from "@/lib/sandbox-repair";
import { Spin } from "@/components/ui";

export function RepairSteps({ lines }: { lines: readonly LiveLine[] }) {
  const steps = lines.filter((l) => l.kind === "stage").slice(-8).reverse();
  if (steps.length === 0) return null;
  return (
    <ol className="repair-steps" aria-label="What the factory is doing, newest first" aria-live="polite">
      {steps.map((l, i) => (
        <li key={`${l.at}-${i}`} className={i === 0 ? "now" : ""}>{l.text}</li>
      ))}
    </ol>
  );
}

export function RepairProgress({ item, lines, chatLink, inChat }: {
  item: WorkItemDoc;
  /** What the repair run that is going has said so far. */
  lines: readonly LiveLine[];
  chatLink?: boolean;
  /** In the chat the final words are already a message of their own, so only the heading is shown. */
  inChat?: boolean;
}) {
  const view = repairView(item);
  if (view === null) return null;
  return (
    <section className={`repair repair-${view.state}`} aria-label="Sandbox repair">
      <h2>
        {view.state === "fixing" && <Spin />}
        {view.title}
      </h2>
      {(inChat !== true || view.state === "fixing") && <p>{view.text.replace(/`/g, "")}</p>}
      {view.state === "fixing" && <RepairSteps lines={lines} />}
      {view.state === "gave_up" && chatLink === true && item.chat_id != null && (
        <p><Link href={`/chat/?id=${encodeURIComponent(item.chat_id)}`}>Open the chat</Link></p>
      )}
    </section>
  );
}
