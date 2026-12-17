"use client";

import { useEffect, useRef, useState } from "react";
import { conversationLive, useBrainstorm, useCanWrite, useFactorySettings, useTalkComments } from "@/lib/data";
import type { Request } from "@/lib/view";
import { CLOSED_STATUSES, clock, costWords, usd } from "@/lib/view";
import { plainText } from "@/lib/markdown";
import { kindLabel, parseRequestSubmission } from "@/lib/request";
import { changes, parseTalk, presence, replyPlaceholder, talkLimit, unanswered, type Step, type Summary, type TalkItem } from "@/lib/talk";
import { useApp, useBilling } from "@/components/app";
import { Check, Loading, autoGrow } from "@/components/ui";
import { Prose } from "@/components/prose";
import { useSentReplies } from "@/lib/sent-replies";

interface Opening {
  readonly at: string;
  readonly by: string;
  readonly title: string;
  readonly kind: string;
  readonly details: string;
  readonly goal: string;
}

/**
 * The conversation about a request, as the whole page.
 *
 * The factory speaks on the left in its own typeface, written as it arrives,
 * with a thread beside it showing what it reads on the way. The person answers
 * on the right. It ends in a summary of what will be built, and nothing is
 * built until someone agrees to it.
 */
export function Conversation({ request }: { request: Request }) {
  const { client, repo, demo, act, version, issues } = useApp();
  const billing = useBilling();
  const record = useBrainstorm(client, request.pending !== undefined || request.id.startsWith("issue-") ? null : request.id, version);
  const transcript = record.state === "ready" ? record.data : null;
  const open = request.status === "in_conversation" || request.status === "starting" || request.status === "needs_info";
  const comments = useTalkComments(client, request.issue, open && transcript?.agreed === undefined, version);
  const canWrite = useCanWrite(client);
  const settings = useFactorySettings(client, version);
  const elsewhere = useSentReplies(request.issue);
  const [mine, setMine] = useState<readonly { readonly at: string; readonly text: string }[]>([]);
  const [text, setText] = useState("");
  const [agreeing, setAgreeing] = useState<number | null>(null);
  const box = useRef<HTMLTextAreaElement>(null);

  const remote = comments.state === "ready" ? parseTalk(comments.data) : [];
  // A reply shows the moment it is sent, until GitHub returns the same words.
  const said = new Set(remote.flatMap((x) => (x.kind === "person" ? [x.text] : x.kind === "act" ? [`/${x.act}${x.version === null ? "" : ` v${x.version}`}`] : [])));
  const waiting = [...mine, ...elsewhere.filter((e) => !mine.some((m) => m.text === e.text))].filter((m) => !said.has(m.text.trim()));
  const sending: TalkItem[] = waiting.filter((m) => !m.text.startsWith("/")).map((m, i) => ({ kind: "person", id: -1 - i, at: m.at, by: "You", text: m.text }));
  const items = [...remote, ...sending];

  const listening = conversationLive(transcript);
  const now = presence({ items, transcript, listening, closed: CLOSED_STATUSES.includes(request.status) });
  const summaries = items.flatMap((x) => (x.kind === "summary" ? [x.summary] : []));
  const latest = summaries.at(-1);
  // A summary someone has replied to is not offered again until the factory has answered the reply.
  const replied = latest !== undefined && unanswered(items.slice(items.findIndex((x) => x.kind === "summary" && x.summary === latest) + 1));
  const agreed = transcript?.agreed;

  // Screen readers hear a message once, when it is whole.
  const finished = [...remote].reverse().find((x) => (x.kind === "factory" && !x.writing && x.text !== "") || x.kind === "summary");
  const announcement = finished === undefined ? "" : finished.kind === "factory" ? `The factory: ${finished.text}` : finished.kind === "summary" ? `The factory proposes: ${finished.summary.build}` : "";

  // Open at the latest message, and follow the writing until the person scrolls
  // away. The page's bottom, not the last message, so the composer covers nothing.
  const follow = useRef(true);
  useEffect(() => {
    const look = (): void => {
      follow.current = window.innerHeight + window.scrollY >= document.documentElement.scrollHeight - 120;
    };
    window.addEventListener("wheel", look, { passive: true });
    window.addEventListener("touchmove", look, { passive: true });
    window.addEventListener("scrollend", look, { passive: true });
    return () => {
      window.removeEventListener("wheel", look);
      window.removeEventListener("touchmove", look);
      window.removeEventListener("scrollend", look);
    };
  }, []);
  const tail = items.at(-1);
  const grown = tail === undefined ? "" : `${tail.id}:${tail.kind === "factory" ? `${tail.text.length}:${tail.steps.length}` : ""}`;
  useEffect(() => {
    if (grown !== "" && follow.current) window.scrollTo({ top: document.documentElement.scrollHeight });
  }, [grown]);

  if (request.pending === undefined && comments.state === "loading" && record.state === "loading") return <Loading what="the conversation" />;

  const issueSummary = request.issue !== null && issues.state === "ready" ? issues.data.find((i) => i.number === request.issue) : undefined;
  const opening: Opening = (() => {
    const p = request.pending;
    if (p !== undefined) {
      return { at: p.created_at, by: "You", title: p.title.trim(), kind: kindLabel(p.kind, p.pipeline), details: (p.details ?? "").trim(), goal: (p.goal ?? "").trim() };
    }
    const parsed = parseRequestSubmission(request.doc?.title ?? issueSummary?.title ?? request.title, request.doc?.body ?? issueSummary?.body ?? null, request.doc?.goal ?? null);
    const actor = request.doc?.source?.actor ?? issueSummary?.user?.login ?? "You";
    return {
      at: request.created_at ?? issueSummary?.created_at ?? "",
      by: actor === "factory" ? "The factory" : actor,
      title: (parsed.title || request.title).trim(),
      kind: kindLabel(request.request_kind, request.pipeline),
      details: (parsed.details ?? "").trim(),
      goal: (parsed.goal ?? "").trim(),
    };
  })();

  if (request.issue === null) {
    return (
      <div className="talk-col">
        <div className="nowhere">
          <b>This request didn&rsquo;t come from an issue on {demo ? "this repository" : repo}, so there&rsquo;s nowhere to answer it here.</b>{" "}
          Send it again as a new request and the conversation carries on there and here.
        </div>
      </div>
    );
  }
  const issue = request.issue;

  const post = async (words: string, toast: string): Promise<boolean> => {
    const turn = { at: new Date().toISOString(), text: words };
    setMine((m) => [...m, turn]);
    const ok = await act(() => client.comment(issue, words), toast);
    if (!ok) setMine((m) => m.filter((x) => x !== turn));
    return ok;
  };
  const send = async (): Promise<void> => {
    const words = text.trim();
    if (words === "") return;
    setText("");
    if (box.current !== null) box.current.style.height = "";
    if (!(await post(words, listening ? "Sent. It's reading your answer." : "Sent. The factory wakes in about half a minute."))) setText(words);
  };
  const agree = async (v: number): Promise<void> => {
    setAgreeing(v);
    if (!(await post(`/agree v${v}`, "Agreed. Starting the build."))) setAgreeing(null);
  };

  // A conversation allowance is a spending cap: it only means something when the model is paid per use.
  const limit = billing === "api_key" ? talkLimit(settings.state === "ready" ? settings.data : null) : null;
  const spent = transcript?.spent_usd ?? 0;
  const ended = agreed !== undefined || transcript?.state === "stopped" || !open;
  const mayWrite = canWrite.state !== "ready" || canWrite.data;

  return (
    <div className="talk-col">
      <div className="convo" role="log" aria-label="Conversation" aria-live="off">
        <div className="said-p">
          <Who by={opening.by} at={opening.at} />
          <Opener o={opening} />
        </div>
        {items.map((x) => {
          if (x.kind === "factory") return <FactoryMessage key={x.id} item={x} />;
          if (x.kind === "person") {
            return (
              <div className={x.id < 0 ? "said-p sending" : "said-p"} key={x.id}>
                <Who by={x.by} at={x.id < 0 ? null : x.at} />
                <Prose className="words" text={x.text} />
              </div>
            );
          }
          if (x.kind === "act") {
            return (
              <p className="said-act" key={x.id}>
                {x.by} {x.act === "agree" ? `agreed${x.version === null ? "" : ` to version ${x.version}`}` : "asked it to try again"}, {clock(x.at)}
                {x.note !== "" && <span>{x.note}</span>}
              </p>
            );
          }
          const s = x.summary;
          const before = summaries.find((y) => y.version === s.version - 1);
          return (
            <SummaryCard
              key={x.id}
              summary={s}
              before={before}
              current={s === latest}
              agreedBy={agreed !== undefined && agreed.version === s.version ? agreed.by : null}
              agreeing={agreeing === s.version}
              mayAgree={mayWrite && !ended && !replied}
              replied={!ended && replied}
              onAgree={() => void agree(s.version)}
              onChange={() => box.current?.focus()}
            />
          );
        })}
        {now.tone === "live" && tail?.kind !== "factory" && (
          <div className="said-f waking" aria-hidden="true">
            <span className="typing"><i /><i /><i /></span>
          </div>
        )}
      </div>
      <p className="sr-only" role="status">{announcement}</p>
      <div className={ended ? "dock over" : "dock"}>
        <div className={`presence ${now.tone}`}>
          {now.tone === "live" || now.tone === "wait" ? <span className="pulse" aria-hidden="true" /> : <span className="cold-dot" aria-hidden="true" />}
          <span className="presence-text">{agreeing !== null && agreed === undefined ? "Agreed. Starting the build…" : now.text}</span>
          {spent > 0 && (
            <span className="talk-spend" title="What this conversation has spent on its model">
              {limit !== null && limit > 0 && (
                <meter min={0} max={limit} value={Math.min(spent, limit)} aria-label="Conversation allowance used" />
              )}
              {billing === "api_key" ? usd(spent) : costWords(spent, billing)}{limit === null ? "" : ` of ${usd(limit)}`}
            </span>
          )}
        </div>
        {!ended && (
          <>
            <form
              className="compose"
              onSubmit={(e) => {
                e.preventDefault();
                void send();
              }}
            >
              <textarea
                ref={box}
                rows={1}
                value={text}
                disabled={!mayWrite}
                aria-label="Your reply"
                placeholder={replyPlaceholder(items, mayWrite)}
                onChange={(e) => {
                  setText(e.target.value);
                  autoGrow(e.target);
                }}
                onKeyDown={(e) => {
                  if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) {
                    e.preventDefault();
                    void send();
                  }
                }}
              />
              <button className="btn go" type="submit" disabled={!mayWrite || text.trim() === ""}>
                Send
              </button>
            </form>
            <div className="hint">
              {mayWrite ? (
                <>
                  Posts to #{issue} as you, and replies typed on GitHub show up here. <kbd>Ctrl</kbd> <kbd>Enter</kbd> sends.
                </>
              ) : (
                <>You can read along. Ask someone with write access to {repo} to reply.</>
              )}
            </div>
          </>
        )}
      </div>
    </div>
  );
}

function Who({ by, at }: { by: string; at: string | null }) {
  return (
    <div className="who">
      <span>{by}</span>
      <span>{at === null ? "Sending" : clock(at)}</span>
    </div>
  );
}

/** One message from the factory: the trail of what it read, then its words. */
function FactoryMessage({ item }: { item: Extract<TalkItem, { kind: "factory" }> }) {
  const looked = item.steps.filter((s) => s.kind === "tool").length;
  return (
    <article className={item.writing ? "said-f writing" : "said-f"}>
      <Who by="The factory" at={item.at} />
      {item.steps.length > 0 &&
        (item.writing ? (
          <Trail steps={item.steps.slice(-8)} />
        ) : (
          <details className="looked">
            <summary>{looked === 0 ? "How it got there" : `Looked at ${looked} ${looked === 1 ? "thing" : "things"}`}</summary>
            <Trail steps={item.steps} />
          </details>
        ))}
      {item.text !== "" && <Prose className="words" text={item.text} />}
    </article>
  );
}

const GLYPH: Readonly<Record<string, string>> = {
  Reading: "M4 1.5h5.5L13 5v9.5H4zM9.2 1.8V5.3h3.5",
  Searching: "M7 2.5a4.5 4.5 0 1 1 0 9 4.5 4.5 0 0 1 0-9zM10.4 10.4 14 14",
  Listing: "M1.5 4h4.2l1.5 1.8h7.3V13h-13z",
  History: "M8 2.5a5.5 5.5 0 1 1-5.3 4M2.5 2.8v3.8h3.8M8 5v3.2l2.2 1.4",
};

function Glyph({ text }: { text: string }) {
  const key = /history/i.test(text) ? "History" : (/^\w+/.exec(text)?.[0] ?? "");
  const d = GLYPH[key] ?? GLYPH["Reading"]!;
  return (
    <svg width="15" height="15" viewBox="0 0 16 16" aria-hidden="true">
      <path d={d} fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinejoin="round" strokeLinecap="round" />
    </svg>
  );
}

/** `backticked` parts of a step are paths and patterns, and read as code. */
function marked(text: string) {
  return text.split("`").map((part, i) => (i % 2 === 1 ? <code key={i}>{part}</code> : part));
}

function Trail({ steps }: { steps: readonly Step[] }) {
  return (
    <ol className="trail-read">
      {steps.map((s, i) => (
        <li key={`${i}-${s.kind}`} className={s.kind}>
          <span className="node">{s.kind === "tool" ? <Glyph text={s.text} /> : null}</span>
          <span>{s.kind === "tool" ? marked(s.text) : plainText(s.text)}</span>
        </li>
      ))}
    </ol>
  );
}

/**
 * What the factory proposes to build. The one structured step in the
 * conversation: agree to it, or say what is wrong and get a new version.
 */
export function SummaryCard({ summary: s, before, current, agreedBy, agreeing, mayAgree, replied, onAgree, onChange }: {
  summary: Summary;
  before: Summary | undefined;
  current: boolean;
  agreedBy: string | null;
  agreeing: boolean;
  mayAgree: boolean;
  replied: boolean;
  onAgree: () => void;
  onChange: () => void;
}) {
  const duplicate = s.duplicate_of !== undefined;
  const title = duplicate ? "This looks like work already open" : "Here’s what I’ll build";
  const body = (
    <>
      <p className="plan-build">{s.build}</p>
      {!duplicate && (
        <>
          <div className="plan-goal">
            <h3>Done when all of this is true</h3>
            {s.promises.length > 0 ? (
              <ul className="plan-promises">
                {s.promises.map((p) => (
                  <li key={p}>{p}</li>
                ))}
              </ul>
            ) : (
              // Proposed before 1.0.0, as one goal.
              <p>{s.goal ?? ""}</p>
            )}
          </div>
          {(s.decisions.length > 0 || s.left_out.length > 0) && (
            <div className="plan-cols">
              {s.decisions.length > 0 && (
                <div>
                  <h3>You decided</h3>
                  <ul className="plan-yes">
                    {s.decisions.map((d) => (
                      <li key={d}><Check /> <span>{d}</span></li>
                    ))}
                  </ul>
                </div>
              )}
              {s.left_out.length > 0 && (
                <div>
                  <h3>Not part of this</h3>
                  <ul className="plan-no">
                    {s.left_out.map((d) => (
                      <li key={d}>{d}</li>
                    ))}
                  </ul>
                </div>
              )}
            </div>
          )}
          {s.details !== undefined && s.details.trim() !== "" && (
            // The long part: everything that would not change what the person sees. The plain lines above are the plan.
            <details className="plan-details">
              <summary>Show details</summary>
              <Prose text={s.details} />
            </details>
          )}
        </>
      )}
    </>
  );
  if (!current && agreedBy === null) {
    return (
      <details className="plan-old">
        <summary>Version {s.version}, replaced</summary>
        {body}
      </details>
    );
  }
  const changed = before === undefined ? [] : changes(before, s);
  const done = agreedBy !== null || agreeing;
  return (
    <section className={done ? "plan agreed" : "plan"} aria-label={`${title}, version ${s.version}`}>
      <header>
        <h2>{title}</h2>
        {s.version > 1 && <span>Version {s.version}</span>}
      </header>
      {body}
      {changed.length > 0 && (
        <details className="plan-changed">
          <summary>What changed since version {s.version - 1}</summary>
          <ul>
            {changed.map((c) => (
              <li key={c}>{c}</li>
            ))}
          </ul>
        </details>
      )}
      {replied && !done && <p className="plan-wait">You replied. The factory is answering.</p>}
      {done ? (
        <p className="plan-done">
          <Check /> {agreedBy !== null ? `Agreed by ${agreedBy}.` : "Agreed. Starting the build…"}
        </p>
      ) : (
        mayAgree && (
          <div className="plan-acts">
            <button className="btn go big" type="button" onClick={onAgree}>
              {duplicate ? "Agree and close this one" : "Agree and build it"}
            </button>
            <button className="btn big" type="button" onClick={onChange}>
              Something’s off
            </button>
          </div>
        )
      )}
    </section>
  );
}

/**
 * The requester's opening submission, laid out with labels.
 *
 * The details are left out when they only repeat the title, which is what a
 * request written as a one-liner looks like.
 */
function Opener({ o }: { o: Opening }) {
  const sameAsTitle = o.details === "" || o.details === o.title;
  return (
    <div className="words opener">
      <p className="opener-top">
        <span className="kind-pill">{o.kind}</span>
      </p>
      <p className="opener-title">{o.title}</p>
      {!sameAsTitle && (
        <>
          <h4 className="opener-label">Details</h4>
          <Prose text={o.details} />
        </>
      )}
      {o.goal !== "" && (
        <>
          <h4 className="opener-label">How you&rsquo;ll know</h4>
          <Prose text={o.goal} />
        </>
      )}
    </div>
  );
}
