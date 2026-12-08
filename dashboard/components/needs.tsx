"use client";

import Link from "next/link";
import { useState } from "react";
import { conversationLive, useBrainstorm, useCheckRuns, useIssueComments, usePull, useVerifierReport } from "@/lib/data";
import { openSummary, lastAsked, parseTalk, unanswered } from "@/lib/talk";
import { questionFrom } from "@/lib/questions";
import type { Need } from "@/lib/view";
import { ago, dur, pipeName, statusLabel, stepName, summaryOf, usd } from "@/lib/view";
import type { Blocked, LiveFile } from "@/lib/types";
import { blockWords } from "@/lib/blocked";
import { splitShort } from "@/lib/short";
import { plainText } from "@/lib/markdown";
import { ruleName } from "@/lib/rules";
import { Prose } from "@/components/prose";
import { evidenceOf } from "@/lib/evidence";
import type { IssueSummary } from "@/lib/github";
import { useApp } from "@/components/app";
import { Film } from "@/components/evidence";
import { Check, Cross, Spin, Out, autoGrow } from "@/components/ui";
import { forgetSentReply, recordSentReply } from "@/lib/sent-replies";

export type Titles = (id: string | null | undefined, fallback: string) => string;
const requestHref = (id: string, tab?: string): string => `/request/?id=${encodeURIComponent(id)}${tab === undefined ? "" : `&tab=${tab}`}`;

/** One thing waiting on you, as the card that lets you deal with it in place. */
export function NeedCard({ need, title, cost, issues }: { need: Need; title: Titles; cost: (id: string | null) => number | null; issues: readonly IssueSummary[] }) {
  switch (need.kind) {
    case "question":
      return <QuestionCard id={need.item.work_item} issue={need.issue} title={title(need.item.work_item, need.item.work_item)} since={need.item.created_at} />;
    case "review":
      return <ReviewCard number={need.pull.number} workItem={need.item?.work_item ?? null} title={title(need.item?.work_item, need.pull.title)} sha={need.pull.head.sha} opened={need.pull.created_at} cost={cost(need.item?.work_item ?? null)} />;
    case "practice":
      return <PracticeCard number={need.pull.number} title={need.pull.title} opened={need.pull.created_at} />;
    case "failed":
      return <FailedCard id={need.item.work_item} number={need.pull.number} title={title(need.item.work_item, need.pull.title)} failures={need.failures} opened={need.pull.created_at} cost={cost(need.item.work_item)} />;
    case "stalled":
      return <StalledCard id={need.item.work_item} title={title(need.item.work_item, need.item.work_item)} live={need.live} since={need.live?.started_at ?? need.item.created_at} cost={cost(need.item.work_item)} />;
    case "escalated":
      return <EscalatedCard id={need.item.work_item} title={title(need.item.work_item, need.item.work_item)} target={need.item.pr ?? issueFrom(need.item.source_ref)} issue={issueFrom(need.item.source_ref)} cost={cost(need.item.work_item)} since={need.item.created_at} />;
    case "trust": {
      const issue = need.issue === null ? undefined : issues.find((i) => i.number === need.issue);
      return <TrustCard id={need.item.work_item} number={need.issue} title={title(need.item.work_item, issue?.title ?? need.item.work_item)} who={issue?.user?.login ?? "someone"} since={issue?.created_at ?? need.item.created_at} />;
    }
    case "outside":
      return <TrustCard id={null} number={need.issue.number} title={need.issue.title} who={need.issue.user?.login ?? "someone"} since={need.issue.created_at} />;
    case "ask":
      return (
        <article className="item">
          <div className="head">
            <div className="where">
              <span className="tag">Asked, no reply yet</span>
              <span>#{need.issue.number}</span>
              <span>opened {ago(need.issue.created_at)}</span>
            </div>
            <h3>{need.issue.title}</h3>
          </div>
          <div className="body">
            <p className="muted">The factory has not answered this yet. <Out href={need.issue.html_url}>Open it on GitHub</Out></p>
          </div>
        </article>
      );
    case "candidate":
      return <CandidateCard c={need.candidate} />;
    case "blocked":
      return <BlockedCard id={need.item.work_item} title={title(need.item.work_item, need.item.work_item)} blocked={need.blocked} issue={issueFrom(need.item.source_ref)} />;
  }
}

/**
 * A body that opens with one or two lines. The rest of it is one click away, whole.
 *
 * text: the full Markdown.
 * className: the class the opening lines are set in.
 */
export function Short({ text, className }: { text: string; className?: string }) {
  const { head, rest } = splitShort(text);
  return (
    <>
      <Prose {...(className === undefined ? {} : { className })} text={head} />
      {rest !== "" && (
        <details className="more">
          <summary>Show the rest</summary>
          <Prose text={rest} />
        </details>
      )}
    </>
  );
}

/**
 * A request the factory is holding: what it waits for, in one line, and the one thing that clears it.
 *
 * The wording comes from `blockWords`, the same words the requests list, the request page, the runs and the top bar use.
 *
 * id: the work item id.
 * title: the request's title.
 * blocked: the block on the item.
 * issue: the issue it came from, or null.
 */
export function BlockedCard({ id, title, blocked, issue }: { id: string; title: string; blocked: Blocked; issue: number | null }) {
  const w = blockWords(blocked);
  return (
    <article className="item ask" id={`blocked-${id}`}>
      <div className="where">
        <span className="tag you">{w.tag}</span>
        {issue !== null && <span>#{issue}</span>}
        <span>since {ago(blocked.since)}</span>
      </div>
      <h3>
        <Link href={requestHref(id)}>{title}</Link>
      </h3>
      <p className="voice small">{w.status}</p>
      {w.steps.length > 0 ? (
        <ol className="steps">
          {w.steps.map((s, i) => (
            <li key={i}>{s}</li>
          ))}
        </ol>
      ) : (
        <p className="muted">{w.action}.</p>
      )}
      <div className="acts">
        {w.button !== null && w.href !== null && (w.href.startsWith("http") ? (
          <a className="btn go" href={w.href} target="_blank" rel="noreferrer">
            {w.button}
          </a>
        ) : (
          <Link className="btn go" href={w.href}>
            {w.button}
          </Link>
        ))}
        <Link className="btn quiet" href={requestHref(id)}>
          Open the request
        </Link>
      </div>
    </article>
  );
}

const cap = (t: string): string => t.charAt(0).toUpperCase() + t.slice(1);

const issueFrom = (ref: string | null | undefined): number | null => {
  const m = /^#(\d+)$/.exec(ref ?? "");
  return m === null ? null : Number(m[1]);
};

function QuestionCard({ id, issue, title, since }: { id: string; issue: number | null; title: string; since: string | undefined }) {
  const { client, act, version } = useApp();
  const convo = useBrainstorm(client, id, version);
  const comments = useIssueComments(client, issue, version);
  const [text, setText] = useState("");
  const [sent, setSent] = useState(false);
  const b = convo.state === "ready" ? convo.data : null;
  const talk = comments.state === "ready" ? parseTalk(comments.data) : [];
  const proposed = openSummary(talk);
  const answering = unanswered(talk);
  const question = answering ? null : (lastAsked(talk) ?? b?.turns.filter((t) => t.who === "factory").at(-1)?.text ?? null);
  const live = conversationLive(b);

  return (
    <article className="item ask">
      <div className="where">
        <span className="tag you">Your answer moves this on</span>
        {issue !== null && <span>#{issue}</span>}
        {since !== undefined && <span>asked {ago(since)}</span>}
      </div>
      <h3>
        <Link href={requestHref(id, "talk")}>{title}</Link>
      </h3>
      <Short className="voice" text={question ?? (answering ? "The factory is answering your latest reply." : "The factory is reading this request.")} />
      {issue === null ? (
        <p className="muted">This came from somewhere without an issue, so there&rsquo;s nowhere to answer it. Send it again as a new request.</p>
      ) : sent ? (
        <p className="listening">
          <Check /> Sent. {live ? "It's reading your answer now." : "The factory replies within about 2 minutes."}{" "}
          <Link href={requestHref(id, "talk")}>Carry on the conversation</Link>
        </p>
      ) : (
        <>
        {proposed !== null && (
          <div className="acts">
            <button
              className="btn go"
              type="button"
              onClick={() => {
                setSent(true);
                void act(() => client.comment(issue, `/agree v${proposed.version}`), "Agreed. Starting the build.", `answered:${id}`).then((ok) => {
                  if (!ok) setSent(false);
                });
              }}
            >
              Agree and build it
            </button>
            <Link className="btn" href={requestHref(id, "talk")}>See the whole summary</Link>
          </div>
        )}
        <form
          className="answer"
          onSubmit={(e) => {
            e.preventDefault();
            const words = text.trim();
            if (words === "") return;
            setSent(true);
            recordSentReply(issue, words);
            void act(() => client.comment(issue, words), "Answered. The factory is picking it up.", `answered:${id}`).then((ok) => {
              if (!ok) {
                setSent(false);
                forgetSentReply(issue, words);
              }
            });
          }}
        >
          <textarea className="field" rows={1} value={text} aria-label={`Your answer to ${title}`} placeholder="Answer here, or on the issue" onChange={(e) => { setText(e.target.value); autoGrow(e.target); }} />
          <button className="btn go" type="submit" disabled={text.trim() === ""}>
            Send
          </button>
          <span className="listening">
            {live ? (
              <>
                <span className="pulse" aria-hidden="true" />
                Listening now. A reply takes a few seconds.
              </>
            ) : (
              <>
                <span className="cold-dot" aria-hidden="true" />
                Answer now. The factory replies within about 2 minutes.
              </>
            )}
          </span>
        </form>
        </>
      )}
    </article>
  );
}

function ReviewCard({ number, workItem, title, sha, opened, cost }: { number: number; workItem: string | null; title: string; sha: string; opened: string; cost: number | null }) {
  const { client, act, ask, version, held } = useApp();
  const gone = held(`pr-gone:${number}`);
  const pr = usePull(client, number, version);
  const checks = useCheckRuns(client, sha);
  const report = useVerifierReport(client, workItem);
  const video = report.state === "ready" ? evidenceOf(report.data).find((e) => e.kind === "video") : undefined;
  const summary = pr.state === "ready" && pr.data !== null ? summaryOf(pr.data.body, 4) : [];
  const failed = checks.state === "ready" && checks.data.some((c) => c.conclusion === "failure" || c.conclusion === "timed_out");
  const running = checks.state === "ready" && checks.data.some((c) => c.status !== "completed");
  const detail = workItem === null ? null : requestHref(workItem, "pr");
  const issueOf = pr.state === "ready" && pr.data !== null ? /#(\d+)/.exec(pr.data.title)?.[1] : undefined;

  if (gone) return null;
  return (
    <article className="item proof">
      <div className="head">
        <div className="where">
          <span className="tag">{statusLabel({ status: "in_review" }, pr.state === "ready" ? pr.data : null, checks.state === "ready" ? checks.data : null)}</span>
          <span>PR #{number}{issueOf !== undefined ? ` for #${issueOf}` : ""}</span>
          <span>opened {ago(opened)}</span>
        </div>
        <h3>{detail === null ? title : <Link href={detail}>{title}</Link>}</h3>
      </div>
      {video !== undefined && (
        <div className="film-wrap">
          <Film client={client} item={video} />
        </div>
      )}
      <div className="body">
        {summary.length > 0 ? (
          <ul className="summary">
            {summary.slice(0, 2).map((s, i) => (
              <li key={i}>{splitShort(s, 200).head}</li>
            ))}
          </ul>
        ) : (
          <p className="muted">{pr.state === "loading" ? "Reading what it changed…" : "The pull request has no summary. The diff says what changed."}</p>
        )}
        <div className="acts">
          <button
            className="btn go"
            type="button"
            onClick={() => void act(() => client.mergePull(number, "squash"), `Merged #${number}. The request closes and its branch goes.`, `pr-gone:${number}`)}
          >
            Merge #{number}
          </button>
          {detail !== null ? (
            <Link className="btn" href={detail}>
              All proof and the diff
            </Link>
          ) : (
            <a className="btn" href={`https://github.com/${client.repo}/pull/${number}`} target="_blank" rel="noopener noreferrer">
              Read it on GitHub
            </a>
          )}
          <button
            className="btn quiet"
            type="button"
            onClick={() => void (async () => {
              const words = await ask({ title: `Request changes on #${number}`, body: "The factory reads this as a correction and tries again.", placeholder: "What should change", confirm: "Request changes" });
              if (words !== null) await act(() => client.requestChanges(number, words), "Changes requested. The factory picks it up within a few minutes.");
            })()}
          >
            Request changes
          </button>
        </div>
        <div className="facts">
          <span>
            {running ? <Spin /> : failed ? <Cross /> : <Check />} {running ? "Checks running" : failed ? "A check failed" : "Checks passed"}
          </span>
          {cost !== null && cost > 0 && (
            <span>
              <b>{usd(cost)}</b> to build
            </span>
          )}
        </div>
      </div>
    </article>
  );
}

function PracticeCard({ number, title, opened }: { number: number; title: string; opened: string }) {
  const { client, act, ask, version, held } = useApp();
  const pr = usePull(client, number, version);
  const summary = pr.state === "ready" && pr.data !== null ? summaryOf(pr.data.body, 3) : [];
  if (held(`pr-gone:${number}`)) return null;
  return (
    <article className="item">
      <div className="where">
        <span className="tag you">A practice to approve</span>
        <span>PR #{number}</span>
        <span>{ago(opened)}</span>
      </div>
      <h3>{cap(title.replace(/^Practice:\s*/i, ""))}</h3>
      {summary.length > 0 ? <Short className="voice small" text={summary.join(" ")} /> :<p className="muted small">A standing instruction someone declared with /practice. Every agent follows it once it is merged.</p>}
      <div className="acts">
        <button className="btn" type="button" onClick={() => void act(() => client.mergePull(number, "squash"), "Adopted. Every agent follows it from the next run.", `pr-gone:${number}`)}>
          Adopt it
        </button>
        <button
          className="btn quiet"
          type="button"
          onClick={() => void (async () => {
            const ok = await ask({ title: `Turn down #${number}?`, body: "The pull request closes. Nothing changes for the agents.", confirm: "Turn it down", noText: true });
            if (ok !== null) await act(() => client.closePull(number), `Closed #${number}.`, `pr-gone:${number}`);
          })()}
        >
          Not this one
        </button>
        <Out href={`https://github.com/${client.repo}/pull/${number}`}>Read it on GitHub</Out>
      </div>
    </article>
  );
}

/**
 * A draft pull request the verifier failed, with nothing working on it any more.
 *
 * The page used to call this "In review" and nothing said the work had failed its checks. It now says so,
 * quotes each failing check in red, and offers the three things a person can do about it.
 *
 * id: the work item id.
 * number: the draft pull request's number.
 * title: the request's title.
 * failures: the verifier's failing lines, with their FAIL labels removed.
 * opened: when the pull request was opened.
 * cost: what the request has spent so far, or null when unknown.
 */
function FailedCard({ id, number, title, failures, opened, cost }: { id: string; number: number; title: string; failures: readonly string[]; opened: string; cost: number | null }) {
  const { client, act, ask } = useApp();
  return (
    <article className="item care">
      <div className="where">
        <span className="tag care">Stalled: verification failed</span>
        <span>PR #{number}</span>
        <span>opened {ago(opened)}</span>
      </div>
      <h3>
        <Link href={requestHref(id, "pr")}>{title}</Link>
      </h3>
      <p className="voice small">The factory built this and stopped. The sandbox check found {failures.length === 1 ? "a problem" : `${failures.length} problems`}, and nothing is working on it now.</p>
      <ul className="verdict" aria-label="What failed">
        {failures.slice(0, 2).map((f, i) => (
          <li key={i}>
            <Cross /> <span>{splitShort(f, 160).head}</span>
          </li>
        ))}
      </ul>
      {(failures.length > 2 || failures.some((f) => splitShort(f, 160).rest !== "")) && (
        <details className="more">
          <summary>Show every failure</summary>
          <ul className="verdict">
            {failures.map((f, i) => (
              <li key={i}>
                <Cross /> <span>{f}</span>
              </li>
            ))}
          </ul>
        </details>
      )}
      <div className="acts">
        <button className="btn go" type="button" onClick={() => void act(() => client.retryRequest(id), "Asked the factory to try again.", `retry:${id}`)}>
          Ask the factory to try again
        </button>
        <Link className="btn" href={requestHref(id, "pr")}>
          Open the pull request
        </Link>
        <button
          className="btn quiet"
          type="button"
          onClick={() => void (async () => {
            const ok = await ask({ title: `Close #${number} without merging?`, body: "The branch stays. The request goes back to the factory, which won't try this attempt again.", confirm: "Close it", noText: true, danger: true });
            if (ok !== null) await act(() => client.closePull(number), `Closed #${number} without merging.`, `pr-gone:${number}`);
          })()}
        >
          Close it
        </button>
      </div>
      {cost !== null && cost > 0 && (
        <div className="facts">
          <span>
            <b>{usd(cost)}</b> spent so far
          </span>
        </div>
      )}
    </article>
  );
}

/**
 * A run that stopped reporting. Shown instead of a spinner that would otherwise go on for hours.
 *
 * id: the work item id.
 * title: the request's title.
 * live: the stalled run's status file, or null when the ledger says running but no file exists.
 * since: when the run began, used for "no progress for 2 h 31 min".
 * cost: what the request has spent so far, or null when unknown.
 */
function StalledCard({ id, title, live, since, cost }: { id: string; title: string; live: LiveFile | null; since: string | undefined; cost: number | null }) {
  const { client, act, ask } = useApp();
  const last = live === null ? "" : stepName(live.step).toLowerCase();
  return (
    <article className="item care">
      <div className="where">
        <span className="tag care">Stopped responding</span>
        <span>No progress for {since === undefined ? "hours" : dur((Date.now() - Date.parse(since)) / 1000)}</span>
      </div>
      <h3>
        <Link href={requestHref(id, "runs")}>{title}</Link>
      </h3>
      <p className="voice small">
        {last === "" ? "The factory says it is running this, but nothing has reported for hours." : `The last thing it reported was ${last}. Nothing has reported since.`} It is probably stuck or was cancelled on GitHub.
      </p>
      <div className="acts">
        <button className="btn go" type="button" onClick={() => void act(() => client.retryRequest(id), "Started again now.", `retry:${id}`)}>
          Retry now
        </button>
        <button
          className="btn quiet"
          type="button"
          onClick={() => void (async () => {
            const why = await ask({ title: "Drop this request?", body: "The factory stops working on it and closes its pull request with your reason. The request's issue stays open.", placeholder: "Why", confirm: "Drop it", danger: true });
            if (why !== null) await act(() => client.dropRequests([id], why), "Dropped. Its pull request closes in a minute.", `dropped:${id}`);
          })()}
        >
          Drop it
        </button>
        <Link className="btn quiet" href={requestHref(id, "runs")}>
          See the runs
        </Link>
      </div>
      {cost !== null && cost > 0 && (
        <div className="facts">
          <span>
            <b>{usd(cost)}</b> spent so far
          </span>
        </div>
      )}
    </article>
  );
}

function EscalatedCard({ id, title, target, issue, cost, since }: { id: string; title: string; target: number | null; issue: number | null; cost: number | null; since: string | undefined }) {
  const { client, act, ask, version } = useApp();
  const comments = useIssueComments(client, target, version);
  const said = comments.state === "ready" ? questionFrom(comments.data) : null;
  return (
    <article className="item">
      <div className="where">
        <span className="tag care">Stuck, needs you</span>
        {issue !== null && <span>#{issue}</span>}
        {since !== undefined && <span>{ago(since)}</span>}
      </div>
      <h3>
        <Link href={requestHref(id)}>{title}</Link>
      </h3>
      <Short className="voice small" text={said ?? "It used its attempts without passing the gates, and stopped rather than guess."} />
      <div className="acts">
        <Link className="btn" href={requestHref(id, "runs")}>
          Read what it tried
        </Link>
        {target !== null && (
          <button
            className="btn"
            type="button"
            onClick={() => void (async () => {
              const words = await ask({ title: "Reply, and hand it back", body: "Answer its question or say what to try. It starts again with your note.", placeholder: "What it should do", confirm: "Send and retry" });
              if (words !== null) await act(() => client.comment(target, `${words}\n\n/retry`), "Sent. It tries again with your note.");
            })()}
          >
            Reply and retry
          </button>
        )}
        <button
          className="btn quiet"
          type="button"
          onClick={() => void (async () => {
            const why = await ask({ title: "Drop this request?", body: "The factory stops working on it and closes its pull request with your reason. The request's issue stays open.", placeholder: "Why", confirm: "Drop it", danger: true });
            if (why !== null) await act(() => client.dropRequests([id], why), "Dropped. Its pull request closes in a minute.", `dropped:${id}`);
          })()}
        >
          Drop it
        </button>
      </div>
      {cost !== null && cost > 0 && (
        <div className="facts">
          <span>
            <b>{usd(cost)}</b> spent trying
          </span>
        </div>
      )}
    </article>
  );
}

function TrustCard({ id, number, title, who, since }: { id: string | null; number: number | null; title: string; who: string; since: string | undefined }) {
  const { client, act, ask, held } = useApp();
  if (number !== null && (held(`issue-gone:${number}`) || held(`issue-accepted:${number}`))) return null;
  return (
    <article className="item">
      <div className="where">
        <span className="tag you">Someone new asked</span>
        {number !== null && <span>#{number}</span>}
        <span>{who}</span>
        {since !== undefined && <span>{ago(since)}</span>}
      </div>
      <h3>{id === null ? title.replace(/^\[\w+\]\s*/, "") : <Link href={requestHref(id)}>{title}</Link>}</h3>
      <p className="muted">{who} can&rsquo;t start work here, so nothing is spent until one of you says so. Letting it start adds the factory:accept label.</p>
      {number !== null && (
        <div className="acts">
          <button className="btn" type="button" onClick={() => void act(() => client.addLabels(number, ["factory:accept"]), `#${number} can start. The factory reads it within a minute.`, `issue-accepted:${number}`)}>
            Let the factory start it
          </button>
          <button
            className="btn quiet"
            type="button"
            onClick={() => void (async () => {
              const ok = await ask({ title: `Close #${number}?`, body: `${who} sees it closed. You can reopen it later.`, confirm: "Close it", noText: true });
              if (ok !== null) await act(() => client.setIssueState(number, "closed"), `Closed #${number}.`, `issue-gone:${number}`);
            })()}
          >
            Close it
          </button>
          <Out href={`https://github.com/${client.repo}/issues/${number}`}>Read it on GitHub</Out>
        </div>
      )}
    </article>
  );
}

function CandidateCard({ c }: { c: Extract<Need, { kind: "candidate" }>["candidate"] }) {
  const { client, act, held } = useApp();
  const fix = c.proposed_fix === "static_rule" ? "a lint rule" : c.proposed_fix === "verification" ? "a check in verification" : c.proposed_fix === "api_change" ? "a change that makes the mistake impossible" : "whatever fits best";
  if (held(`candidate-decided:${c.id}`)) return null;
  return (
    <article className="item">
      <div className="where">
        <span className="tag">A rule it could add</span>
        <span>seen {c.occurrences} {c.occurrences === 1 ? "time" : "times"}</span>
      </div>
      <h3>
        <Link href="/guardrails/">{ruleName(c.problem_class)}</Link>
      </h3>
      {c.sources[0]?.quote !== undefined && <Short className="voice small" text={`“${plainText(c.sources[0].quote)}”`} />}
      <p className="muted small">Adding it starts a hardening run that writes {fix}, with an example it must catch.</p>
      <div className="acts">
        <button className="btn" type="button" onClick={() => void act(() => client.decideCandidate(c.id, "accept"), "Accepted. Hardening starts shortly.", `candidate-decided:${c.id}`)}>
          Add the rule
        </button>
        <button className="btn quiet" type="button" onClick={() => void act(() => client.decideCandidate(c.id, "reject"), "Noted. It won't be proposed again.", `candidate-decided:${c.id}`)}>
          Not a rule
        </button>
      </div>
    </article>
  );
}

/**
 * The one block on the waiting list.
 *
 * count: how many settings have no decision. Zero hides the block.
 */
export function SettingsBlock({ count }: { count: number }) {
  if (count <= 0) return null;
  const word = count === 1 ? "setting is" : "settings are";
  return (
    <article className="item ask">
      <div className="head">
        <div className="where">
          <span className="tag you">Your answer moves this on</span>
        </div>
        <h3>{count} {word} waiting</h3>
      </div>
      <div className="body">
        <p>A factory job is paused until each one is used, faked, or ignored. The queued work starts on its own once the list is clear.</p>
        <div className="acts">
          <Link className="btn" href="/env/">Open the settings screen</Link>
        </div>
      </div>
    </article>
  );
}

export { pipeName };
