/**
 * Purpose:
 *   Turns the runner's recorded reasons into sentences written for a person. The runner stores the
 *   text of its own internal skip message ("its answer was unusable: no JSON object in the reply") in
 *   a work item's `routing.reason`; printed as-is it reads like a stack trace. This file maps those
 *   messages, and the short reason codes a newer runner writes, to plain language.
 *
 * Key terms:
 *   - Routing: how a request was assigned to a kind of work (product work, gardening, hardening).
 *   - Reason code: a short stable identifier (`routing_fallback`) a newer runner stores instead of prose.
 *   - Legacy reason: the prose an older runner stored. Recognised by its wording until old records age out.
 *
 * Exports:
 *   - `reasonText`: a recorded reason as words with no internal file names or codes in them.
 */

import { plainText } from "./markdown";

/** Short codes a runner may store in `routing.reason`, and what each means to a person. */
const CODES: Readonly<Record<string, string>> = {
  routing_fallback: "the router could not answer",
  router_unavailable: "the router could not answer",
  table_match: "it matched a routing rule",
  label: "the issue carried a label that decides it",
  person: "a person chose it",
};

/** Wording an older runner used when the router failed and it fell back to the default. */
const LEGACY_FAILURE = /unusable|no json|triage failed|\(triage failed\)|could not|couldn't|failed to|not valid json|empty reply/i;

/** Internal file names that mean nothing to a person. */
const FILE_NAME = /\b[\w-]+\.(?:json|ya?ml|md|lock)\b/gi;


/**
 * A recorded reason as plain words.
 *
 * A reason code becomes its meaning. A legacy failure message becomes "the router could not answer".
 * Anything else has its Markdown and internal file names removed and is returned lower-cased at the
 * start so it can follow "because".
 *
 * reason: `routing.reason`, `last_error` or similar, or null.
 */
export function reasonText(reason: string | null | undefined): string {
  const raw = (reason ?? "").trim();
  if (raw === "") return "";
  const code = CODES[raw.toLowerCase()];
  if (code !== undefined) return code;
  if (LEGACY_FAILURE.test(raw)) return "the router could not answer";
  const words = plainText(raw).replace(FILE_NAME, "").replace(/\s+/g, " ").trim();
  return words;
}

