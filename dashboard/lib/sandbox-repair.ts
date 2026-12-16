/**
 * What a request says about the fix of its sandbox. The runner writes the sentences (`waiting` while it
 * works, `blocked_reason` when it stops); this only decides which one to show, under which heading.
 * A repair that is over stops being shown once the request moves on.
 */
import type { WorkItemDoc } from "@bsf/shared";

export interface RepairView {
  readonly state: "fixing" | "fixed" | "gave_up";
  readonly title: string;
  readonly text: string;
}

export function repairView(item: Pick<WorkItemDoc, "status" | "repair" | "waiting" | "blocked_reason"> | null | undefined): RepairView | null {
  const repair = item?.repair;
  if (item === null || item === undefined || repair === undefined) return null;
  if (repair.state === "gave_up") {
    if (item.status !== "escalated" && item.status !== "blocked") return null;
    return { state: "gave_up", title: "The sandbox could not be fixed", text: item.blocked_reason ?? "The factory stopped trying." };
  }
  if (item.status !== "queued" || !item.waiting) return null;
  return { state: repair.state, title: repair.state === "fixing" ? "Fixing the sandbox first" : "Sandbox fixed", text: item.waiting };
}
