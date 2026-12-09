"use client";

import type { GitHubClient } from "@/lib/github";
import { useProofManifest } from "@/lib/data";
import { currencyLabel, groupProof, NOT_VIEWED_WORDS, observedWords, proofArtifacts, type ProofArtifact } from "@/lib/proof";
import type { EvidenceItem } from "@/lib/evidence";
import type { StoredRoleReport } from "@/lib/types";
import { Document, Film, Still } from "@/components/evidence";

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

function Artifact({ client, a, head }: { client: GitHubClient; a: ProofArtifact; head: string | null }) {
  const item = itemOf(a);
  const stale = currencyLabel(a, head);
  const where = [a.route, a.viewport].filter((x): x is string => x !== null && x !== "").join(", ");
  return (
    <div className="proof-art" data-observed={a.observed}>
      <div className="proof-meta">
        <span className={a.observed === "does_not_hold" ? "badge stop" : a.observed === "holds" ? "badge done" : "badge"}>{observedWords(a.observed)}</span>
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
 * reports: the stored role reports, used when no manifest exists.
 * head: the pull request's head commit, to mark artifacts taken against older code.
 * body: the pull request description, whose pictures count as used by the briefer.
 */
export function Proof({ client, workItem, reports, head, body }: { client: GitHubClient; workItem: string | null; reports: readonly { readonly role: string; readonly report: StoredRoleReport }[]; head: string | null; body: string | null }) {
  const manifest = useProofManifest(client, workItem);
  if (manifest.state === "loading") return null;
  const artifacts = proofArtifacts(manifest.state === "ready" ? manifest.data : null, reports);
  if (artifacts.length === 0) return null;
  const { groups, rest } = groupProof(artifacts, body);
  return (
    <section className="proof">
      <h2 className="sect">Proof</h2>
      {groups.map((g, i) => (
        <details key={g.check} className="proof-group" open={i === 0 || g.artifacts.some((a) => a.observed === "does_not_hold")}>
          <summary>
            {g.check} <span className="muted">{g.artifacts.length === 1 ? "1 artifact" : `${g.artifacts.length} artifacts`}</span>
          </summary>
          <div className="evidence">
            {g.artifacts.map((a) => (
              <Artifact key={a.id} client={client} a={a} head={head} />
            ))}
          </div>
        </details>
      ))}
      {rest.length > 0 && (
        <details className="proof-group past" open={groups.length === 0}>
          <summary>
            All evidence <span className="muted">{rest.length} more</span>
          </summary>
          <div className="evidence">
            {rest.map((a) => (
              <Artifact key={a.id} client={client} a={a} head={head} />
            ))}
          </div>
        </details>
      )}
    </section>
  );
}
