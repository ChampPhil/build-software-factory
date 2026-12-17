"use client";

import type { ReactNode } from "react";
import { createContext, useCallback, useContext, useMemo, useRef, useState } from "react";
import type { LiveDoc, StateDoc } from "@bsf/shared";
import type { GitHubClient, IssueSummary, PullSummary } from "@/lib/github";
import { GitHubHttpError } from "@/lib/github";
import type { Loaded } from "@/lib/data";
import type { GuardrailEntry } from "@/lib/guardrails";
import type { CoverageFile, BaselinesFile, IndexFile, LedgerFile, LiveFile } from "@/lib/types";
import type { FirstRequest, PendingRequest } from "@/lib/request";
import type { Need, Request, Signals } from "@/lib/view";
import { billingFromSettings, type BillingKind } from "@/lib/settings";
import { Dialog, autoGrow } from "@/components/ui";

/**
 * What every page shares: who is signed in, the client, the factory's core
 * records (read once by the shell, so moving between pages is instant and the
 * rate limit is spent once), and the three ways the interface talks back: a
 * toast for something done, a question for something that needs a word, and
 * the new-request form.
 */
export interface App {
  readonly repo: string;
  readonly demo: boolean;
  readonly client: GitHubClient;
  /** Bumped after every action, so the reads that depend on it run again at once. */
  readonly version: number;
  readonly bump: () => void;
  readonly index: Loaded<IndexFile | null>;
  readonly ledger: Loaded<LedgerFile | null>;
  /** Single shared v2 factory state (`state.json` on `refs/factory/data`). */
  readonly factoryState?: Loaded<StateDoc | null>;
  /** Active v2 live stream docs (`refs/factory/live/*`), polled every 5s. */
  readonly liveStreams?: Loaded<readonly LiveDoc[]>;
  /**
   * Runs that are really going: live files with finished, over-and-done and stale ones removed (see `settleLive`).
   * Stays `loading` until the ledger and index have been read too, so a page never judges a live file against nothing.
   */
  readonly live: Loaded<readonly LiveFile[]>;
  /** Live runs that stopped reporting. They are on the Waiting on you list and are never drawn as running. */
  readonly stalled: readonly LiveFile[];
  /** Everything waiting on a person, in the order worth their time. The one list the Briefing, nav count and Requests tabs share. */
  readonly needs: readonly Need[];
  /** Which requests are on `needs`, and which have a live run that is making progress. */
  readonly signals: Signals;
  /** Every request, one row each, however many records mention it. The Requests page, its tabs, the nav number and the search palette read this. */
  readonly requests: readonly Request[];
  /** False until the work item files behind `requests` have been read, so titles are not placeholders. */
  readonly requestsReady: boolean;
  /** True once every record a page needs to judge the factory (index, ledger, live, pulls, issues, verdicts) has arrived or failed. */
  readonly ready: boolean;
  readonly pulls: Loaded<readonly PullSummary[]>;
  readonly issues: Loaded<readonly IssueSummary[]>;
  readonly guardrails: Loaded<{ readonly list: readonly GuardrailEntry[] | null; readonly baselines: BaselinesFile | null; readonly coverage: CoverageFile | null }>;
  /** The factory's settings file as text; null when there is none. */
  readonly settings: Loaded<string | null>;
  readonly installed: boolean | null;
  readonly toast: (text: string, slot?: string) => void;
  /**
   * Run an action against GitHub and say how it went. Returns whether it worked.
   * A refusal (the demo, a missing permission) is said in words, never thrown.
   */
  readonly act: (fn: () => Promise<unknown>, done: string, hold?: string) => Promise<boolean>;
  /** True while the page is showing an action as done that the records have not confirmed yet (see lib/optimistic). */
  readonly held: (key: string) => boolean;
  /** Every held key with the time it was sent, for views that lay several held actions over the records. */
  readonly heldAll: Readonly<Record<string, number>>;
  /** Ask for a few words before an action: a reason, a note, a comment. Null when cancelled. */
  readonly ask: (q: Ask) => Promise<string | null>;
  readonly compose: (initial?: FirstRequest & { kind?: string }) => void;
  /** Optimistic requests submitted in this browser session whose `#issue` has not yet landed in `ledger.json`. */
  readonly pendingRequests: readonly PendingRequest[];
  /** Records a newly created GitHub issue from `RequestForm` so all views show it at second zero. */
  readonly recordSentRequest: (req: PendingRequest) => void;
}

export interface Ask {
  readonly title: string;
  readonly body?: string;
  readonly placeholder?: string;
  readonly confirm: string;
  /** A question that only needs a yes. */
  readonly noText?: boolean;
  readonly danger?: boolean;
  readonly initial?: string;
}

const Ctx = createContext<App | null>(null);
export const AppProvider = Ctx.Provider;

/** The signed-in shell, or null where there is none (a test, a static page). */
export function useAppOrNull(): App | null {
  return useContext(Ctx);
}

export function useApp(): App {
  const app = useContext(Ctx);
  if (app === null) throw new Error("useApp outside the signed-in shell");
  return app;
}

/** How this repository's models are paid for. The one place every page asks, so a subscription never reads as spend. */
export function useBilling(): BillingKind {
  const app = useAppOrNull();
  return billingFromSettings(app?.settings.state === "ready" ? app.settings.data : null);
}

export function explain(e: unknown): string {
  if (e instanceof GitHubHttpError) return e.human;
  if (e instanceof Error && e.message !== "") return e.message;
  return "That did not go through. Try again in a moment.";
}

/** Toasts and the ask dialog, which the shell renders once. */
export function useTalkBack(): {
  toast: (text: string, slot?: string) => void;
  ask: (q: Ask) => Promise<string | null>;
  layer: ReactNode;
} {
  const [toasts, setToasts] = useState<readonly { id: number; text: string; slot?: string }[]>([]);
  const next = useRef(1);
  const toast = useCallback((text: string, slot?: string) => {
    const id = next.current++;
    // A toast in the same slot takes the place of the one before it.
    setToasts((t) => {
      const at = slot === undefined ? -1 : t.findIndex((x) => x.slot === slot);
      if (at < 0) return [...t.slice(-2), { id, text, ...(slot === undefined ? {} : { slot }) }];
      return t.map((x, i) => (i === at ? { id, text, ...(slot === undefined ? {} : { slot }) } : x));
    });
    window.setTimeout(() => setToasts((t) => t.filter((x) => x.id !== id)), 6000);
  }, []);

  const [asking, setAsking] = useState<(Ask & { resolve: (v: string | null) => void }) | null>(null);
  const ask = useCallback((q: Ask) => new Promise<string | null>((resolve) => setAsking({ ...q, resolve })), []);
  const close = useCallback(
    (v: string | null) => {
      setAsking((a) => {
        a?.resolve(v);
        return null;
      });
    },
    [],
  );

  const layer = useMemo(
    () => (
      <>
        {asking !== null && <AskDialog q={asking} onDone={close} />}
        <div className="toasts" role="status" aria-live="polite">
          {toasts.map((t) => (
            <div className="toast" key={t.id}>
              <span>{t.text}</span>
              <button className="link" type="button" onClick={() => setToasts((all) => all.filter((x) => x.id !== t.id))}>
                Dismiss
              </button>
            </div>
          ))}
        </div>
      </>
    ),
    [asking, toasts, close],
  );
  return { toast, ask, layer };
}

function AskDialog({ q, onDone }: { q: Ask; onDone: (v: string | null) => void }) {
  const [text, setText] = useState(q.initial ?? "");
  const cancel = useCallback(() => onDone(null), [onDone]);
  return (
    <Dialog title={q.title} onClose={cancel} size="small">
      <form
        onSubmit={(e) => {
          e.preventDefault();
          if (q.noText !== true && text.trim() === "") return;
          onDone(q.noText === true ? "" : text.trim());
        }}
      >
        {q.body !== undefined && <p>{q.body}</p>}
        {q.noText !== true && (
          <textarea
            className="field"
            rows={3}
            data-autofocus
            value={text}
            placeholder={q.placeholder}
            aria-label={q.title}
            onChange={(e) => {
              setText(e.target.value);
              autoGrow(e.target);
            }}
          />
        )}
        <div className="acts end">
          <button className="btn quiet" type="button" onClick={cancel}>
            Cancel
          </button>
          <button className={q.danger === true ? "btn danger" : "btn go"} type="submit" disabled={q.noText !== true && text.trim() === ""} {...(q.noText === true ? { "data-autofocus": true } : {})}>
            {q.confirm}
          </button>
        </div>
      </form>
    </Dialog>
  );
}
