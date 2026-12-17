"use client";

import type { GitHubClient } from "@/lib/github";
import { briefedProof, currencyLabel, groupProof, NOT_VIEWED_WORDS, observedWords, proofArtifacts, type ProofArtifact } from "@/lib/proof";
import type { EvidenceItem } from "@/lib/evidence";
import { verdictOf } from "@/lib/truth";
import type { StoredRoleReport } from "@/lib/types";
import { Document, Film, Still } from "@/components/evidence";
import { Diagram } from "@/components/diagram";
import { Prose } from "@/components/prose";
import { Check, Cross } from "@/components/ui";

/**
 * The Proof view: every "verified" claim opens onto its evidence. Artifacts are grouped by the acceptance check
 * they address; each shows at readable size with its factual line below and a badge for what its author saw.
 * Red is only for "does not hold". Whatever is not tied to a check stays in a collapsed "All evidence" list.
 */

const itemOf = (a: ProofArtifact): EvidenceItem => ({
  kind: a.kind === "recording" ? "video" : a.kind === "screenshot" ? "image" : "text",
  file: a.file,
  // The factual line sits below as a plain caption; a leading verdict word is already the badge.
  caption: a.line.replace(/^\s*(?:FAIL(?:ED)?|PASS(?:ED)?)\b\s*[:\-–—]?\s*/i, "") || a.line,
  path: a.path,
  seconds: a.seconds,
  bytes: a.bytes,
  posterPath: a.posterPath,
});

/**
 * The ids of artifacts whose author did not look at them: the record says `looked: false`. Old records have no
 * such field and give nothing here.
 */
export function notLookedIds(manifest: unknown): ReadonlySet<string> {
  const out = new Set<string>();
  const list: unknown = (manifest as { artifacts?: unknown } | null)?.artifacts;
  if (!Array.isArray(list)) return out;
  for (const a of list as readonly { id?: unknown; looked?: unknown }[]) if (a.looked === false && typeof a.id === "string") out.add(a.id);
  return out;
}

/** Amber, like the other "not checked" marks: it says nobody confirmed it, not that it is broken. */
export const NOT_LOOKED_WORDS = "Not looked at";
const NOT_LOOKED_STYLE = { color: "var(--care)", background: "var(--care-wash)" } as const;

function Artifact({ client, a, head, notLooked }: { client: GitHubClient; a: ProofArtifact; head: string | null; notLooked: boolean }) {
  const item = itemOf(a);
  const stale = currencyLabel(a, head);
  const where = [a.route, a.viewport].filter((x): x is string => x !== null && x !== "").join(", ");
  return (
    <div className="proof-art" data-observed={a.observed}>
      <div className="proof-meta">
        <span className={a.observed === "does_not_hold" ? "badge stop" : a.observed === "holds" ? "badge done" : "badge"}>{observedWords(a.observed)}</span>
        {notLooked && <span className="badge" style={NOT_LOOKED_STYLE}>{NOT_LOOKED_WORDS}</span>}
        {stale !== null && <span className="badge">{stale}</span>}
        {where !== "" && <span className="muted small">{where}</span>}
      </div>
      {item.kind === "video" ? (
        <Film client={client} item={item} />
      ) : item.kind === "image" ? (
        <Still client={client} item={item} />
      ) : a.path !== "" ? (
        <Document client={client} item={item} />
      ) : (
        <figure className="still">
          <figcaption className="caption">
            {a.kind.replace("_", " ")}: <code>{a.file}</code>. {a.line}
          </figcaption>
        </figure>
      )}
      {a.observed === "not_viewed" && <p className="muted small">{NOT_VIEWED_WORDS}</p>}
    </div>
  );
}

/**
 * The Proof view for a request's pull request.
 *
 * reports: the role reports drawn from the request's newest finished run.
 * head: the pull request's head commit, to mark artifacts taken against older code.
 * body: the pull request description, whose pictures count as used by the briefer.
 */
export function Proof({ client, reports, head, body }: { client: GitHubClient; workItem: string | null; reports: readonly { readonly role: string; readonly report: StoredRoleReport }[]; head: string | null; body: string | null }) {
  // No file lists what was looked at: the proof is what the run itself kept.
  const artifacts = proofArtifacts(null, reports);
  const unlooked = notLookedIds(null);
  const briefed = briefedProof(reports, artifacts);
  // The second agent's own line for each thing it checked, the passes as well as the failures.
  const verdict = verdictOf(reports.find((r) => r.role === "verifier")?.report ?? null);
  const checked = [...verdict.failures.map((words) => ({ words, failed: true })), ...verdict.passes.map((words) => ({ words, failed: false }))];
  if (artifacts.length === 0 && briefed.items.length === 0 && checked.length === 0) return null;
  const { groups, rest } = groupProof(artifacts.filter((a) => !briefed.used.has(a.id)), body);
  return (
    <section className="proof">
      <h2 className="sect">Proof</h2>
      {checked.length > 0 && (
        <ul className="verdict-lines" aria-label="What was checked">
          {checked.map((c, i) => (
            <li key={i} className={c.failed ? "caption verdict-fail" : "caption verdict-pass"}>
              {c.failed ? <Cross /> : <Check />}
              <span>
                <span className="sr-only">{c.failed ? "Failed: " : "Passed: "}</span>
                {c.words}
              </span>
            </li>
          ))}
        </ul>
      )}
      {briefed.items.length > 0 && (
        <div className="proof-briefed">
          <h3 className="proof-sub">What was built, and how it was checked</h3>
          {briefed.items.map((it, i) =>
            it.kind === "diagram" ? (
              <figure key={i} className="proof-diagram">
                {it.title !== "" && <figcaption className="caption"><strong>{it.title}</strong></figcaption>}
                <Diagram source={it.source} />
              </figure>
            ) : (
              <div className="evidence" key={i}>
                <Artifact client={client} a={it.artifact} head={head} notLooked={unlooked.has(it.artifact.id)} />
              </div>
            ),
          )}
        </div>
      )}
      {groups.map((g, i) => (
        <details key={g.check} className="proof-group" open={i === 0 || g.artifacts.some((a) => a.observed === "does_not_hold")}>
          <summary>
            {g.check} <span className="muted">{g.artifacts.length === 1 ? "1 artifact" : `${g.artifacts.length} artifacts`}</span>
          </summary>
          <div className="evidence stack">
            {g.artifacts.map((a) => (
              <Artifact key={a.id} client={client} a={a} head={head} notLooked={unlooked.has(a.id)} />
            ))}
          </div>
        </details>
      ))}
      {briefed.technical !== "" && (
        <details className="proof-group past">
          <summary>Technical breakdown</summary>
          <Prose text={briefed.technical} />
        </details>
      )}
      {briefed.conceptual !== "" && (
        <details className="proof-group past">
          <summary>Conceptual breakdown</summary>
          <Prose text={briefed.conceptual} />
        </details>
      )}
      {rest.length > 0 && (
        <details className="proof-group past" open={groups.length === 0}>
          <summary>
            All evidence <span className="muted">{rest.length} more</span>
          </summary>
          <div className="evidence stack">
            {rest.map((a) => (
              <Artifact key={a.id} client={client} a={a} head={head} notLooked={unlooked.has(a.id)} />
            ))}
          </div>
        </details>
      )}
    </section>
  );
}
