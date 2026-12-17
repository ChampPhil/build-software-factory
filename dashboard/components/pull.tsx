"use client";

import { useState } from "react";
import { useCheckRuns, useIssueComments, usePull, usePullFiles, useProofReports, useRequestWaiting } from "@/lib/data";
import type { CheckRunSummary, PullFile } from "@/lib/github";
import { groupChecks } from "@/lib/checks";
import { clock, summaryOf, ago } from "@/lib/view";
import { parsePatch } from "@/lib/diff";
import { useApp } from "@/components/app";
import { shownBefore } from "@/components/evidence";
import { Proof } from "@/components/proof";
import { mediaNames, repeatsProof } from "@/lib/evidence";
import { Prose } from "@/components/prose";
import { forgetSentReply, recordSentReply, useSentReplies } from "@/lib/sent-replies";
import { promiseLineKind, promiseLineReason, promiseOverview, reportSummary, type PromiseLineKind } from "@bsf/shared";
import { Check, Cross, Loading, Out, Pending, PauseMark, Problem, Spin, Unchecked, autoGrow } from "@/components/ui";
import { isPausedItem } from "@/lib/paused";

type Method = "squash" | "merge" | "rebase";
const METHOD_WORDS: Record<Method, string> = { squash: "Squash and merge", merge: "Merge", rebase: "Rebase and merge" };

/** One checklist line of the promise overview, split into what a reader sees first and what folds away. */
function promiseRow(line: string): { readonly kind: PromiseLineKind; readonly title: string; readonly more: string; readonly reason: { readonly kind: string; readonly label: string } | null } {
  const m = /^- \[( |x)\] ([\s\S]*)$/.exec(line);
  const kind = promiseLineKind(line);
  const reason = promiseLineReason(line);
  const text = (m?.[2] ?? line).replace(/\*\*/g, "");
  const at = text.indexOf(" — ");
  return at < 0 ? { kind, title: text, more: "", reason } : { kind, title: text.slice(0, at), more: text.slice(at + 3).replace(/^Not checked\. [^:]+: /, ""), reason };
}

/** Held is green, failed is red, not checked is amber: a promise nobody could check has not failed. */
function Mark({ kind }: { readonly kind: PromiseLineKind }) {
  return kind === "held" ? <Check /> : kind === "failed" ? <Cross /> : kind === "unchecked" ? <Unchecked /> : <Pending />;
}

/** The promises, one short line each; the evidence for a promise folds under that line. */
function PromiseRows({ lines }: { readonly lines: readonly string[] }) {
  return (
    <ul className="pr-rows">
      {lines.map((l, i) => {
        const r = promiseRow(l);
        return (
          <li key={i} className={r.kind === "held" ? "ok" : "open"} data-kind={r.kind}>
            <span className="mark"><Mark kind={r.kind} /></span>
            <div>
              <span className="row-title">{r.title}</span>
              {r.reason !== null && <span className="row-reason" data-reason={r.reason.kind}>{r.reason.label}</span>}
              {r.more !== "" && (
                <details className="row-more">
                  <summary>{r.kind === "held" ? "How it was checked" : "Why"}</summary>
                  <p>{r.more}</p>
                </details>
              )}
            </div>
          </li>
        );
      })}
    </ul>
  );
}

/** The places a reviewer must look, as the briefer wrote them; the other roles' only when there is no briefing. */
function focusOf(reports: readonly { readonly role: string; readonly report: { readonly focus?: readonly { readonly title: string; readonly detail: string; readonly files?: readonly string[] }[] } | null }[]) {
  const briefed = reports.find((r) => r.role === "briefer")?.report?.focus ?? [];
  return briefed.length > 0 ? briefed : reports.flatMap((r) => r.report?.focus ?? []);
}

/**
 * A pull request, read and merged here rather than on GitHub.
 *
 * The order is the order a reviewer wants: what it does in a few sentences,
 * the recording of it working, whether the checks passed, then the diff for
 * anyone who wants to read it line by line, with comments on any line. The
 * merge bar stays at the bottom of the screen the whole way down.
 */
export function PullPane({ number, workItem }: { number: number; workItem: string | null }) {
  const { client, repo, act, ask, version, held } = useApp();
  const sentHere = useSentReplies(number);
  const pr = usePull(client, number, version);
  const files = usePullFiles(client, number, version);
  const sha = pr.state === "ready" && pr.data !== null ? pr.data.head.sha : null;
  const checks = useCheckRuns(client, sha);
  const proof = useProofReports(client, workItem);
  const request = useRequestWaiting(client, workItem);
  const rawWaiting: unknown = request.state === "ready" ? request.data?.waiting : undefined;
  const waitingObj =
    rawWaiting !== null && typeof rawWaiting === "object"
      ? (rawWaiting as { readonly acting: boolean; readonly state: string; readonly for: string; readonly ends_when: string; readonly since: string })
      : null;
  // Waiting for a usage limit: the request page says so once, above every tab. Here it is only not an error.
  const paused = request.state === "ready" && isPausedItem(request.data);
  const waitingText = !paused && typeof rawWaiting === "string" && rawWaiting.trim() !== "" ? rawWaiting : null;
  const comments = useIssueComments(client, number, version);
  const [method, setMethod] = useState<Method>("squash");
  const [viewed, setViewed] = useState<ReadonlySet<string>>(new Set());
  const [note, setNote] = useState("");

  if (pr.state === "loading") return <Loading what={`pull request #${number}`} />;
  if (pr.state === "error") return <Problem error={pr.error} retry={pr.retry} />;
  const p = pr.data;
  if (p === null) return <p className="muted">Pull request #{number} isn&rsquo;t on GitHub any more. It may have been deleted with its branch.</p>;

  // The PR's lead lines from the record the PR text was drawn from; a PR the factory did not write has only its text.
  const stored = proof.state === "ready" ? reportSummary(proof.data.map((q) => ({ role: q.role, report: q.report?.report ?? null }))) : [];
  const summary = stored.length > 0 ? stored : summaryOf(p.body);
  // The same failed, not-checked and count lines the PR prints under its summary, from the same records.
  const promised = promiseOverview(proof.state === "ready" ? proof.data.map((q) => ({ role: q.role, report: q.report?.report ?? null })) : []);
  const focus = proof.state === "ready" ? focusOf(proof.data.map((q) => ({ role: q.role, report: (q.report?.report ?? null) as never }))) : [];
  // The proof drawn once at the top; the description's own pictures and every comment repeating them are folded below.
  const seenProof = new Set<string>([...(proof.state === "ready" ? shownBefore(proof.data.map((q) => q.report)) : []), ...mediaNames(p.body)]);
  const open = p.state === "open";
  const grouped = groupChecks(checks.state === "ready" ? checks.data : []);
  const { failing, running, waitingOnYou } = grouped;

  const merge = async (): Promise<void> => {
    await act(() => client.mergePull(number, method), `Merged #${number}. The request closes and its branch goes.`, `pr-gone:${number}`);
  };
  const requestChanges = async (): Promise<void> => {
    const words = await ask({ title: `Request changes on #${number}`, body: "Say what's wrong. The factory reads this as a correction and tries again; it also holds the pull request from merging itself.", placeholder: "What should change", confirm: "Request changes" });
    if (words !== null) await act(() => client.requestChanges(number, words), "Changes requested. The factory picks it up within a few minutes.", `changes-requested:${number}`);
  };
  const close = async (): Promise<void> => {
    const ok = await ask({ title: `Close #${number} without merging?`, body: "The branch stays, and you can reopen it on GitHub. The request goes back to the factory, which won't try this attempt again.", confirm: "Close it", noText: true, danger: true });
    if (ok !== null) await act(() => client.closePull(number), `Closed #${number} without merging.`, `pr-gone:${number}`);
  };
  const approve = async (): Promise<void> => {
    await act(() => client.approvePull(number), `Approved #${number}.`, `approved:${number}`);
  };
  const commentOnLine = async (f: PullFile, line: number, side: "LEFT" | "RIGHT"): Promise<void> => {
    const words = await ask({ title: `Comment on ${f.filename}, line ${line}`, placeholder: "What's wrong with this line", confirm: "Comment" });
    if (words !== null) await act(() => client.createReviewComment(number, { body: words, commit: p.head.sha, path: f.filename, line, side }), "Commented on the line. The factory reads it as a correction.");
  };

  return (
    <div className="pr">
      {summary.length > 0 && (
        <ul className="pr-summary">
          {summary.map((s, i) => (
            <li key={i}>{s}</li>
          ))}
        </ul>
      )}
      {(promised.failed.length > 0 || promised.notChecked.length > 0 || promised.count !== null || promised.guardrailCount !== null) && (
        <section className="pr-promised" aria-label="What was promised">
          {promised.failed.length > 0 && (
            <>
              <h3 className="failed">Failed ({promised.failed.length})</h3>
              <Prose text={promised.failed.map((l) => `- ${l}`).join("\n")} breaks={false} />
            </>
          )}
          {promised.notChecked.length > 0 && (
            <>
              <h3 className="unchecked-h">Not checked ({promised.notChecked.length})</h3>
              <Prose text={promised.notChecked.map((l) => `- ${l}`).join("\n")} breaks={false} />
            </>
          )}
          {promised.count !== null && <p className="pr-count">{promised.count}.</p>}
          {promised.details.length > 0 && <PromiseRows lines={promised.details} />}
          {promised.guardrailCount !== null && <p className="pr-count">{promised.guardrailCount}.</p>}
          {promised.guardrailDetails.length > 0 && (
            <details className="pr-fold">
              <summary>Each guardrail check</summary>
              <PromiseRows lines={promised.guardrailDetails} />
            </details>
          )}
        </section>
      )}
      {focus.length > 0 && (
        <section className="pr-focus" aria-label="Key things to focus on">
          <h2 className="sect">Look at these</h2>
          <ul>
            {focus.map((f, i) => (
              <li key={i}>
                <b>{f.title}</b> <span>{f.detail}</span>
                {(f.files ?? []).length > 0 && <small>{(f.files ?? []).join(", ")}</small>}
              </li>
            ))}
          </ul>
        </section>
      )}
      {p.merged && (
        <div className="merged-note">
          <Check /> Merged {clock(p.merged_at)}. The request is closed.
        </div>
      )}
      {!open && !p.merged && <div className="callout">Closed without merging. <Out href={p.html_url}>Reopen it on GitHub</Out></div>}
      {open && waitingObj !== null && (
        <section className={waitingObj.acting ? "waiting-note acting" : "waiting-note"} data-waiting={waitingObj.state}>
          <p className="waiting-lead">{waitingObj.acting ? "The factory is working on this" : "Waiting for"}</p>
          <dl>
            <dt>What</dt><dd>{waitingObj.for}</dd>
            <dt>It ends when</dt><dd>{waitingObj.ends_when}</dd>
            <dt>Since</dt><dd><time dateTime={waitingObj.since}>{ago(waitingObj.since)}</time></dd>
          </dl>
        </section>
      )}
      {open && waitingObj === null && waitingText !== null && (
        <section className="waiting-note">
          <p className="waiting-lead">Waiting for</p>
          <p className="small">{waitingText}</p>
        </section>
      )}


      <Proof client={client} workItem={workItem} reports={proof.state === "ready" ? proof.data : []} head={p.head.sha} body={p.body} />

      <div className="two">
        <section>
          <h2 className="sect">Checks</h2>
          {checks.state === "loading" && <Loading what="the checks" />}
          {checks.state === "ready" && <ChecksList checks={checks.data} paused={paused} />}
          {open && (
            <div className="check">
              {p.mergeable_state === "dirty" ? <Cross /> : p.mergeable_state === "behind" ? <Pending /> : <Check />}
              <span>
                {p.mergeable_state === "dirty"
                  ? "Conflicts with main. The factory rebuilds it on the current main when it next runs."
                  : p.mergeable_state === "behind"
                    ? "Behind main. Merging updates it first."
                    : p.mergeable_state === "blocked"
                      ? "Blocked by a rule on main, usually a required check or review."
                      : "Up to date with main. No conflicts."}
              </span>
            </div>
          )}
        </section>
        <section>
          <h2 className="sect">At a glance</h2>
          <dl className="kv">
            <dt>Change</dt>
            <dd>
              <span className="add">+{p.additions}</span> <span className="del">−{p.deletions}</span> in {p.changed_files} {p.changed_files === 1 ? "file" : "files"}
            </dd>
            <dt>Branch</dt>
            <dd>
              <code>{p.head.ref}</code> into <code>{p.base.ref}</code>
            </dd>
            <dt>Opened</dt>
            <dd>{ago(p.created_at)} by {p.user?.login ?? "someone"}</dd>
          </dl>
          {p.body !== null && p.body.trim() !== "" && (
            <details className="past">
              <summary>The whole description</summary>
              <Prose text={p.body} />
            </details>
          )}
          <p className="read-more">
            <Out href={p.html_url}>Open on GitHub</Out>
            <Out href={`https://github.com/${repo}/pull/${number}/files`}>The diff on GitHub</Out>
          </p>
        </section>
      </div>

      <h2 className="sect" id="diff">
        Files changed <span className="muted">{files.state === "ready" ? `${files.data.length} files, ${viewed.size} viewed` : ""}</span>
      </h2>
      {files.state === "loading" && <Loading what="the diff" />}
      {files.state === "error" && <Problem error={files.error} retry={files.retry} />}
      {files.state === "ready" && files.data.length === 0 && <p className="muted">No files changed, which usually means the branch is already merged.</p>}
      {files.state === "ready" && files.data.length > 0 && (
        <>
          {open && <p className="muted small">Select a line number to comment on that line.</p>}
          <div className="files">
            {files.data.map((f, i) => (
              <FileDiff
                key={f.filename}
                file={f}
                open={i === 0 && f.changes <= 400}
                viewed={viewed.has(f.filename)}
                onViewed={(v) => setViewed((s) => { const n = new Set(s); if (v) n.add(f.filename); else n.delete(f.filename); return n; })}
                {...(open ? { onLine: (line: number, side: "LEFT" | "RIGHT") => void commentOnLine(f, line, side) } : {})}
              />
            ))}
          </div>
        </>
      )}

      <h2 className="sect">Conversation on the pull request</h2>
      <div className="thread compact">
        {comments.state === "ready" && comments.data.length === 0 && <p className="muted">No comments yet.</p>}
        {comments.state === "ready" &&
          comments.data.map((c) => {
            const bot = c.user?.type === "Bot" || /\[bot\]$/.test(c.user?.login ?? "");
            // Proof the page already shows (above, in the description or in an earlier comment) is folded, not drawn again.
            const folded = repeatsProof(c.body, seenProof);
            for (const n of mediaNames(c.body)) seenProof.add(n);
            if (folded) {
              return (
                <div className={bot ? "turn f" : "turn p"} key={c.id}>
                  <div className="who">
                    <span>{bot ? "The factory" : (c.user?.login ?? "someone")}</span>
                    <span>{clock(c.created_at)}</span>
                  </div>
                  <details className="more">
                    <summary>Repeats the proof shown above</summary>
                    <Prose className="text" text={c.body} />
                  </details>
                </div>
              );
            }
            return (
              <div className={bot ? "turn f" : "turn p"} key={c.id}>
                <div className="who">
                  <span>{bot ? "The factory" : (c.user?.login ?? "someone")}</span>
                  <span>{clock(c.created_at)}</span>
                </div>
                <Prose className="text" text={c.body} />
              </div>
            );
          })}
      </div>
      {sentHere
        .filter((m) => comments.state !== "ready" || !comments.data.some((c) => c.body.trim() === m.text))
        .map((m, i) => (
          <div className="turn p sending" key={`sending-${i}`}>
            <div className="who">
              <span>You</span>
            </div>
            <Prose className="text" text={m.text} />
          </div>
        ))}
      {held(`approved:${number}`) && <p className="muted small">You approved this.</p>}
      {held(`changes-requested:${number}`) && <p className="muted small">You asked for changes. The factory is picking it up.</p>}
      <form
        className="compose"
        onSubmit={(e) => {
          e.preventDefault();
          const words = note.trim();
          if (words === "") return;
          // The comment shows in the thread at once, until GitHub returns it; a refusal takes it back and keeps the words.
          recordSentReply(number, words);
          setNote("");
          void act(() => client.comment(number, words), "Commented on the pull request.").then((ok) => {
            if (!ok) {
              forgetSentReply(number, words);
              setNote(words);
            }
          });
        }}
      >
        <textarea rows={1} value={note} aria-label="Comment on the pull request" placeholder={`Comment on #${number}`} onChange={(e) => { setNote(e.target.value); autoGrow(e.target); }} />
        <button className="btn" type="submit" disabled={note.trim() === ""}>
          Comment
        </button>
      </form>

      {open && p.draft && (
        <div className="mergebar draft">
          <div className="in">
            <span className="what">{paused ? "Paused until the usage limit resets. Nothing is wrong with this change." : waitingObj?.for ?? waitingText ?? (request.state === "ready" && request.data?.status === "running" ? "The builder is working on this change." : "The factory is still working on this draft.")}{waitingObj && !waitingObj.acting ? ` ${waitingObj.ends_when}` : ""}</span>
            <button className="btn quiet" type="button" onClick={() => void close()}>
              Close without merging
            </button>
            <Out href={p.html_url}>Open on GitHub</Out>
          </div>
        </div>
      )}
      {open && !p.draft && (
        <div className="mergebar">
          <div className="in">
            <span className="what">
              {failing.length > 0
                  ? `${failing.length} ${failing.length === 1 ? "check failed" : "checks failed"}. GitHub may refuse the merge.`
                  : waitingOnYou.length > 0
                    ? `${waitingOnYou.map((c) => c.name).join(", ")} ${waitingOnYou.length === 1 ? "waits" : "wait"} for you.`
                    : running.length > 0
                    ? "Checks are still running."
                    : "Merging closes the request and deletes the branch."}
            </span>
            <button className="btn quiet" type="button" onClick={() => void close()}>
              Close without merging
            </button>
            <button className="btn" type="button" onClick={() => void requestChanges()}>
              Request changes
            </button>
            <button className="btn" type="button" onClick={() => void approve()}>
              Approve
            </button>
            <span className="split">
              <button className="btn go" type="button" disabled={p.draft || held(`pr-gone:${number}`)} onClick={() => void merge()}>
                {METHOD_WORDS[method]}
              </button>
              <select aria-label="How to merge" value={method} onChange={(e) => setMethod(e.target.value as Method)}>
                <option value="squash">Squash</option>
                <option value="merge">Merge commit</option>
                <option value="rebase">Rebase</option>
              </select>
            </span>
          </div>
        </div>
      )}
    </div>
  );
}

/** `paused`: the request waits for a usage limit. Its checks wait too: a neutral one is that wait, not "does not apply", and is never drawn as a failure. */
export function ChecksList({ checks, paused = false }: { checks: readonly CheckRunSummary[]; paused?: boolean }) {
  if (checks.length === 0) return <p className="muted">No checks reported on this commit yet.</p>;
  const grouped = groupChecks(checks);
  const applicable = paused ? [...grouped.applicable, ...grouped.notApplicable.filter((c) => c.conclusion === "neutral")] : grouped.applicable;
  const notApplicable = paused ? grouped.notApplicable.filter((c) => c.conclusion !== "neutral") : grouped.notApplicable;
  const line = (c: CheckRunSummary) => (
    <div className="check" key={c.id}>
      {c.status !== "completed" ? <Spin /> : paused && c.conclusion === "neutral" ? <PauseMark /> : c.conclusion === "success" || c.conclusion === "neutral" || c.conclusion === "skipped" ? <Check /> : c.conclusion === "action_required" ? <Pending /> : <Cross />}
      <span>
        <b>{c.name}</b>
        {c.output?.title != null && c.output.title !== "" ? `. ${c.output.title}` : c.status !== "completed" ? ". Running." : ""}
      </span>
    </div>
  );
  return (
    <div className="checks">
      {applicable.map(line)}
      {notApplicable.length > 0 && (
        <details className="checks-na">
          <summary className="muted">
            {notApplicable.length} {notApplicable.length === 1 ? "check does" : "checks do"} not apply to this pull request
          </summary>
          {notApplicable.map(line)}
        </details>
      )}
    </div>
  );
}

function FileDiff({
  file, open, viewed, onViewed, onLine,
}: {
  file: PullFile;
  open: boolean;
  viewed: boolean;
  onViewed: (v: boolean) => void;
  onLine?: (line: number, side: "LEFT" | "RIGHT") => void;
}) {
  const lines = file.patch === undefined ? null : parsePatch(file.patch);
  return (
    <details className="file" open={open && !viewed}>
      <summary>
        <span className="fname">{file.filename}</span>
        <span className="delta">
          <span className="add">+{file.additions}</span> <span className="del">−{file.deletions}</span>
        </span>
        <label className="viewed" onClick={(e) => e.stopPropagation()}>
          <input type="checkbox" checked={viewed} onChange={(e) => onViewed(e.target.checked)} /> Viewed
        </label>
      </summary>
      {lines === null ? (
        <p className="muted small pad">No text diff: a binary file, or one too large for GitHub to return.</p>
      ) : (
        <div className="patch" aria-label={`Changes in ${file.filename}`}>
          {lines.map((l, i) =>
            l.kind === "@" ? (
              <div className="h" key={i}>
                <span />
                <span />
                <span>{l.text}</span>
              </div>
            ) : (
              <div className={l.kind === "+" ? "p" : l.kind === "-" ? "m" : ""} key={i}>
                {onLine === undefined ? (
                  <span className="ln">{l.now ?? l.old}</span>
                ) : (
                  <button
                    className="ln"
                    type="button"
                    aria-label={`Comment on line ${l.now ?? l.old}`}
                    onClick={() => onLine(l.now ?? l.old ?? 1, l.kind === "-" ? "LEFT" : "RIGHT")}
                  >
                    {l.now ?? l.old}
                  </button>
                )}
                <span>{l.kind === " " ? "" : l.kind}</span>
                <span>{l.text}</span>
              </div>
            ),
          )}
        </div>
      )}
    </details>
  );
}
