"use client";

import type { ReactNode } from "react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import {
  readSession, reloadSession, clearSession, writeSession, connectRepo, selectRepo, repoFromAddress, demoFromAddress, startDemo, validRepo, type Session,
} from "@/lib/session";
import { repoBarLabel } from "@/lib/repo-label";
import { isDemo } from "@/lib/demo";
import { completeGithubLogin, needsRefresh, refreshSession, REFRESH_MARGIN_MS } from "@/lib/github-login";
import { GitHubClient } from "@/lib/github";
import { useClient, useFactorySettings, useFactoryState, useGuardrails, useIssues, useLive, useLiveStreams, usePulls, useVerdicts, useWorkItems, type Loaded } from "@/lib/data";
import { settleLive, signalsFrom } from "@/lib/truth";
import { needSignal, useAttentionSignals } from "@/lib/notify";
import type { Blocked, IndexFile, LedgerFile, LiveFile } from "@/lib/types";
import { indexFromState, ledgerFromState } from "@/lib/from-state";
import { readSettings } from "@/lib/settings";
import { blockedIndicator } from "@/lib/blocked";
import { oppositeKey, runAction, sweep, type Held, type HeldData } from "@/lib/optimistic";
import { issueOf, needsFrom, requestsFrom, requestIds, statusName } from "@/lib/view";
import type { PendingRequest } from "@/lib/request";
import { outcomeWords, watchDispatch } from "@/lib/dispatch-watch";
import { SignIn } from "@/components/sign-in";
import { Landing } from "@/components/landing";
import { BrandCredit } from "@/components/brand-credit";
import { UpdateBanner } from "@/components/update-banner";
import { AppProvider, explain, useApp, useTalkBack, type App } from "@/components/app";
import { Chev, Dialog, Mark, SearchIcon } from "@/components/ui";

const NAV = [
  { href: "/", label: "Chat" },
  { href: "/requests/", label: "Requests" },
  { href: "/runs/", label: "Runs" },
  { href: "/guardrails/", label: "Guardrails" },
  { href: "/spend/", label: "Spend" },
  { href: "/factory/", label: "Factory" },
] as const;

/** Which top-level section a path belongs to, so a request's page lights up Requests. A path that is no section (the 404 page) lights up none. */
function sectionOf(path: string): string {
  const p = path.endsWith("/") ? path : `${path}/`;
  if (p === "/" || p === "/chat/") return "/";
  if (p.startsWith("/request")) return "/requests/";
  return NAV.find((n) => n.href !== "/" && p.startsWith(n.href))?.href ?? "";
}

type Theme = "system" | "light" | "dark";
const THEME_KEY = "bsf.theme";
function readTheme(): Theme {
  try {
    const t = window.localStorage.getItem(THEME_KEY);
    return t === "light" || t === "dark" ? t : "system";
  } catch {
    return "system";
  }
}
function applyTheme(t: Theme): void {
  if (t === "system") delete document.documentElement.dataset["theme"];
  else document.documentElement.dataset["theme"] = t;
}

export function Shell({ children }: { children: ReactNode }) {
  const [session, setSession] = useState<Session | null>(null);
  const [ready, setReady] = useState(false);

  // A link can name a repository (`?repo=owner/name`) or ask for the demo (`?demo`).
  const [linkRepo, setLinkRepo] = useState<string | null>(null);
  const [switching, setSwitching] = useState<string | null>(null);

  // What the sign-in page needs when GitHub has just sent the person back, or when a sign-in ended.
  const [resume, setResume] = useState<Session | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  useEffect(() => {
    applyTheme(readTheme());
    let live = true;
    void (async () => {
      // Coming back from GitHub: the sign-in page checks the repository and lets the person in.
      const back = await completeGithubLogin();
      if (!live) return;
      if (back.handled) {
        if (back.session !== undefined) setResume(back.session);
        else if (back.error !== undefined) setNotice(back.error);
        setSession(null);
        setReady(true);
        return;
      }

      let current = readSession();
      const search = window.location.search;
      if (current === null && demoFromAddress(search)) current = startDemo();

      // A GitHub sign-in lasts 8 hours; renew it before the first request rather than after a failure.
      if (current !== null && needsRefresh(current)) {
        const renewed = await refreshSession(current);
        if (!live) return;
        if (renewed.ok) current = renewed.session;
        else if (renewed.reason === "ended") {
          clearSession();
          current = null;
          setNotice("Your sign-in with GitHub ended. Sign in again to carry on.");
        }
      }

      setSession(current);
      const named = repoFromAddress(search);
      if (current !== null && named !== null && named !== current.repo) setLinkRepo(named);
      setReady(true);
    })();
    return () => {
      live = false;
    };
  }, []);

  // Another tab in this sitting can sign in or sign out. The storage event
  // fires in the other tabs, not in the one that wrote, so this tab follows
  // the shared copy instead of keeping a stale one.
  useEffect(() => {
    const onStore = (e: StorageEvent): void => {
      if (e.key === null || e.key === THEME_KEY || !e.key.startsWith("bsf.")) return;
      setSession(reloadSession());
    };
    window.addEventListener("storage", onStore);
    return () => window.removeEventListener("storage", onStore);
  }, []);

  // Keep a GitHub sign-in alive while the tab stays open: renew just before it expires,
  // and again when the tab wakes up, since a sleeping tab's timer can run late.
  const refreshToken = session?.refreshToken ?? null;
  const expiresAt = session?.expiresAt ?? null;
  useEffect(() => {
    if (session === null || refreshToken === null || expiresAt === null) return;
    const renew = async (): Promise<void> => {
      const current = readSession();
      if (current === null || !needsRefresh(current)) return;
      const renewed = await refreshSession(current);
      if (renewed.ok) setSession(renewed.session);
      else if (renewed.reason === "ended") {
        clearSession();
        setSession(null);
        setNotice("Your sign-in with GitHub ended. Sign in again to carry on.");
      }
    };
    const timer = window.setTimeout(() => void renew(), Math.max(0, expiresAt - REFRESH_MARGIN_MS - Date.now()));
    const onVisible = (): void => {
      if (!document.hidden) void renew();
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener("visibilitychange", onVisible);
    };
    // The session object itself is not a dependency: a renewal replaces these two values, which re-arms the timer.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [refreshToken, expiresAt]);

  /**
   * Show a connected repository, or connect one and then show it.
   *
   * The first sign-in already started the list. This appends a new name
   * and selects it, after the token is checked against that repository.
   */
  async function switchTo(repoName: string): Promise<void> {
    if (session === null) return;
    if (!validRepo(repoName)) {
      setSwitching("Give the repository as owner/name.");
      return;
    }
    const name = repoName.trim();
    if (name === session.repo) return;
    setSwitching(null);
    try {
      const access = await new GitHubClient({ token: session.token, repo: name }).checkAccess();
      if (!access.ok) {
        setSwitching(access.reason);
        return;
      }
      // Connect first, then choose. selectRepo only accepts a name on the list.
      const repos = connectRepo(session.repos ?? [session.repo], name);
      const active = selectRepo(repos, session.repo, name);
      const next = writeSession({ ...session, repo: active, repos });
      setSession(next);
      setLinkRepo(null);
      window.history.replaceState({}, "", window.location.pathname);
    } catch (err) {
      setSwitching((err as Error).message);
    }
  }

  const [wantsSignIn, setWantsSignIn] = useState(false);

  if (!ready) {
    // The session is read after hydration, so this frame exists either way.
    // Rendering the sign-in form here would flash it past a signed-in user;
    // rendering nothing leaves a blank page. So: the mark, which is true in
    // both cases.
    return (
      <div className="boot" aria-busy="true">
        <span className="brand">
          <Mark />
          Software Factory
        </span>
      </div>
    );
  }

  if (session === null) {
    // Two audiences, told apart by the link rather than by a guess about
    // where somebody came from. A link that names a repository is the one
    // setup hands over, so that person wants the sign-in and nothing else.
    // Anybody else arrived at the root because a friend sent it, and wants to
    // know what this is before giving an agent commit rights.
    const handedOver =
      new URL(window.location.href).searchParams.get("repo") !== null ||
      window.location.pathname.replace(/\/+$/, "") !== "" ||
      resume !== null ||
      notice !== null;
    if (!handedOver && !wantsSignIn) {
      return (
        <Landing
          onSignIn={() => setWantsSignIn(true)}
          onDemo={() => {
            setResume(null);
            setNotice(null);
            setSession(startDemo());
          }}
        />
      );
    }
    return (
      <SignIn
        onSignedIn={(s) => {
          setResume(null);
          setNotice(null);
          setSession(s);
        }}
        resume={resume}
        notice={notice}
      />
    );
  }

  return (
    <SignedIn
      key={session.repo}
      session={session}
      linkRepo={linkRepo}
      switching={switching}
      onSwitch={(r) => void switchTo(r)}
      onStay={() => setLinkRepo(null)}
      onSignOut={() => {
        clearSession();
        setSession(null);
      }}
    >
      {children}
    </SignedIn>
  );
}

function SignedIn({
  session, linkRepo, switching, onSwitch, onStay, onSignOut, children,
}: {
  session: Session;
  linkRepo: string | null;
  switching: string | null;
  onSwitch: (repo: string) => void;
  onStay: () => void;
  onSignOut: () => void;
  children: ReactNode;
}) {
  const demo = isDemo(session.token, session.repo);
  // Depending on the two fields keeps the identity of `auth` stable across a
  // re-render that produced an equal session object.
  const auth = useMemo(() => ({ token: session.token, repo: session.repo }), [session.token, session.repo]);
  const client = useClient(auth);
  const [version, setVersion] = useState(0);
  const bump = useCallback(() => setVersion((v) => v + 1), []);

  const factoryState = useFactoryState(client, version);
  const liveRaw = useLive(client, version);
  const liveStreams = useLiveStreams(client, version);
  const pulls = usePulls(client, version);
  const issues = useIssues(client, version);
  const guardrails = useGuardrails(client);
  const settings = useFactorySettings(client);
  const installed = settings.state === "ready" ? settings.data !== null : null;
  // The queue and the figures are worked out from `state.json`, the one record the factory keeps of its work.
  const monthlyBudget = useMemo(() => {
    const yaml = settings.state === "ready" ? settings.data : null;
    const v = yaml === null ? null : readSettings(yaml)["monthly_budget"];
    return typeof v === "number" ? v : null;
  }, [settings]);
  const ledger = useMemo<Loaded<LedgerFile | null>>(
    () => (factoryState.state === "ready" ? { state: "ready", data: ledgerFromState(factoryState.data), at: factoryState.at } : factoryState),
    [factoryState],
  );
  const index = useMemo<Loaded<IndexFile | null>>(
    () => (factoryState.state === "ready" ? { state: "ready", data: indexFromState(factoryState.data, monthlyBudget), at: factoryState.at } : factoryState),
    [factoryState, monthlyBudget],
  );

  const pendingKey = `bsf.pending.${session.repo}`;
  const [rawPending, setRawPending] = useState<readonly PendingRequest[]>(() => {
    try {
      const saved = window.sessionStorage.getItem(pendingKey);
      if (saved === null) return [];
      const parsed = JSON.parse(saved) as unknown;
      if (!Array.isArray(parsed)) return [];
      const cutoff = Date.now() - 15 * 60_000;
      return (parsed as PendingRequest[]).filter(
        (p) => typeof p?.issue === "number" && typeof p?.title === "string" && (Date.parse(p.created_at) || 0) > cutoff,
      );
    } catch {
      return [];
    }
  });

  const recordSentRequest = useCallback(
    (req: PendingRequest) => {
      setRawPending((prev) => {
        const keyOf = (p: PendingRequest) => (p.issue > 0 ? `issue:${p.issue}` : `title:${p.title.trim().toLowerCase()}`);
        const reqKey = keyOf(req);
        const next = [req, ...prev.filter((p) => keyOf(p) !== reqKey)].slice(0, 10);
        try {
          window.sessionStorage.setItem(pendingKey, JSON.stringify(next));
        } catch {
          /* sessionStorage unavailable */
        }
        return next;
      });
    },
    [pendingKey],
  );

  // Drop optimistic pending entries once `ledger.open` or v2 `state.open_items` records them, or after 15 minutes.
  const pendingRequests = useMemo(() => {
    const cutoff = Date.now() - 15 * 60_000;
    const knownIssues = new Set<number>();
    const knownTitles = new Set<string>();
    if (ledger.state === "ready" && ledger.data !== null) {
      for (const o of ledger.data.open) {
        const n = issueOf(o.source_ref);
        if (n !== null) knownIssues.add(n);
      }
    }
    if (factoryState.state === "ready" && factoryState.data !== null) {
      for (const item of factoryState.data.open_items) {
        if (item.issue !== null) knownIssues.add(item.issue);
        knownTitles.add(item.title.trim().toLowerCase());
      }
    }
    return rawPending.filter((p) => {
      if ((Date.parse(p.created_at) || 0) <= cutoff) return false;
      if (p.issue > 0 && knownIssues.has(p.issue)) return false;
      if (p.issue === 0 && knownTitles.has(p.title.trim().toLowerCase())) return false;
      return true;
    });
  }, [rawPending, ledger, factoryState]);

  const { toast, ask, layer } = useTalkBack();
  const [palette, setPalette] = useState(false);
  const path = usePathname();
  const router = useRouter();
  const isChatPage = sectionOf(path) === "/";

  // What the page has already shown as done, until the records say so (or sixty seconds pass).
  const [held, setHeld] = useState<Held>({});
  const act = useCallback(
    (fn: () => Promise<unknown>, done: string, key?: string): Promise<boolean> =>
      runAction(
        fn,
        done,
        {
          say: toast,
          refresh: bump,
          // A button that started a workflow says how that run ended, where it was clicked.
          watch: (d, slot) => {
            if (client === null || demo) return;
            void watchDispatch(client, d).then((o) => {
              toast(outcomeWords(d.what, o), slot);
              bump();
            });
          },
          hold: (k) =>
            setHeld((h) => {
              const other = oppositeKey(k);
              const { [other ?? ""]: _undone, ...rest } = h;
              return { ...rest, [k]: Date.now() };
            }),
          release: (k) =>
            setHeld((h) => {
              const { [k]: _gone, ...rest } = h;
              return rest;
            }),
        },
        key,
        explain,
      ),
    [toast, bump, client, demo],
  );
  // When the page last finished loading fresh records: what settles an action no record names quickly.
  const refreshedAt = [pulls, issues, ledger].flatMap((r) => (r.state === "ready" ? [r.at.getTime()] : [])).reduce<number | null>((m, t) => (m === null || t > m ? t : m), null);
  const heldData: HeldData = {
    pulls: pulls.state === "ready" ? pulls.data : null,
    issues: issues.state === "ready" ? issues.data : null,
    open: ledger.state === "ready" ? (ledger.data?.open ?? []) : null,
    pendingGuardrails: guardrails.state === "ready" ? (guardrails.data.list ?? []).filter((g) => g.status === "proposed").map((g) => g.id) : null,
    refreshedAt,
  };
  const heldNow = useRef(heldData);
  heldNow.current = heldData;
  const toldSlow = useRef(new Set<string>());
  useEffect(() => {
    if (Object.keys(held).length === 0) return;
    const check = (): void => {
      const r = sweep(held, Date.now(), heldNow.current);
      const fresh = r.slow.filter((k) => !toldSlow.current.has(k));
      for (const k of fresh) toldSlow.current.add(k);
      if (fresh.length > 0) toast("The factory has not confirmed that after ten minutes. It was sent; check the issue on GitHub, or do it again.");
      if (Object.keys(r.held).length !== Object.keys(held).length) setHeld(r.held);
    };
    check();
    const id = window.setInterval(check, 5_000);
    return () => window.clearInterval(id);
  }, [held, pulls, issues, ledger, guardrails, toast]);

  // Every 15 seconds while the page is visible, ask whether the factory's records moved; every 5
  // while something the person did is waiting to be confirmed. A 304 costs nothing.
  const waiting = Object.keys(held).length > 0;
  useEffect(() => {
    if (client === null || demo) return;
    let etag: string | null = null;
    let stopped = false;
    const tick = async (): Promise<void> => {
      if (stopped || document.visibilityState !== "visible") return;
      try {
        const r = await client.dataRefChanged(etag);
        etag = r.etag;
        if (r.changed) bump();
      } catch {
        /* a failed poll is not worth a message; the next one tries again */
      }
    };
    void tick();
    const id = window.setInterval(() => void tick(), waiting ? 5_000 : 15_000);
    return () => {
      stopped = true;
      window.clearInterval(id);
    };
  }, [client, demo, bump, waiting]);

  // "/" or Ctrl-K opens the palette from anywhere that is not a text field.
  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      const t = e.target as HTMLElement | null;
      const typing = t !== null && (t.tagName === "INPUT" || t.tagName === "TEXTAREA" || t.tagName === "SELECT" || t.isContentEditable);
      if ((e.key === "k" && (e.metaKey || e.ctrlKey)) || (e.key === "/" && !typing)) {
        e.preventDefault();
        setPalette(true);
      }
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, []);

  // What is really going. Merge v2 `liveStreams` (`refs/factory/live/*`) with settled v1 live files so every page agrees.
  const ledgerData = ledger.state === "ready" ? ledger.data : null;
  const stateData = factoryState.state === "ready" ? factoryState.data : null;
  const finishedRunIds = [
    ...(index.state === "ready" ? (index.data?.recent_runs ?? []) : []),
    ...(stateData?.recent_runs.filter((r) => r.outcome !== "running").map((r) => r.id) ?? []),
  ];
  const settled = useMemo(
    () => (liveRaw.state === "ready" && ledger.state !== "loading" && index.state !== "loading" ? settleLive({ live: liveRaw.data, finishedRunIds, ledger: ledgerData }) : null),
    // `finishedRunIds` and `ledgerData` are derived from `index`, `ledger`, and `factoryState`, which are listed.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [liveRaw, ledger, index, factoryState],
  );
  const v2LiveFiles = useMemo<readonly LiveFile[]>(() => {
    if (liveStreams.state !== "ready") return [];
    const out: LiveFile[] = [];
    for (const d of liveStreams.data) {
      if (d.kind !== "work") continue;
      const wi = d.work_item ?? d.id;
      out.push({
        schema: "live/1",
        work_item: wi,
        run: d.id,
        pipeline: "product_work",
        step: d.stage,
        attempt: d.attempt,
        max_attempts: d.max_attempts,
        started_at: d.updated_at,
        updated_at: d.updated_at,
        cost_usd: d.spent_usd,
        spent_usd: d.spent_usd,
      } as unknown as LiveFile);
    }
    return out;
  }, [liveStreams]);
  const mergedActiveLive = useMemo<readonly LiveFile[]>(() => {
    const byWi = new Map<string, LiveFile>();
    for (const f of settled?.active ?? []) byWi.set(f.work_item, f);
    for (const f of v2LiveFiles) byWi.set(f.work_item, f);
    return [...byWi.values()];
  }, [settled, v2LiveFiles]);
  const live: Loaded<readonly LiveFile[]> =
    liveRaw.state === "error" && liveStreams.state !== "ready"
      ? liveRaw
      : (liveRaw.state === "ready" && settled !== null) || liveStreams.state === "ready"
        ? { state: "ready", data: mergedActiveLive, at: liveStreams.state === "ready" ? liveStreams.at : liveRaw.state === "ready" ? liveRaw.at : new Date() }
        : { state: "loading" };

  // Drafts the factory may have given up on: their verifier report says whether the checks failed.
  const draftNumbers = new Set(pulls.state === "ready" ? pulls.data.filter((p) => p.draft).map((p) => p.number) : []);
  const verdictIds = (ledgerData?.open ?? []).filter((o) => o.status === "in_review" && o.pr != null && draftNumbers.has(o.pr)).map((o) => o.work_item);
  const verdicts = useVerdicts(client, verdictIds);

  // A ledger written before the block was recorded does not carry it, so the work item files are read for it.
  const openIds = (ledgerData?.open ?? []).map((o) => o.work_item).slice(0, 40);
  const openDocs = useWorkItems(client, openIds);
  const blocks: Record<string, Blocked> = {};
  if (openDocs.state === "ready") for (const [id, d] of Object.entries(openDocs.data)) if (d.blocked !== undefined) blocks[id] = d.blocked;
  const needsList = needsFrom({
    blocks,
    ledger: ledgerData,
    pulls: pulls.state === "ready" ? pulls.data : [],
    issues: issues.state === "ready" ? issues.data : [],
    proposed: guardrails.state === "ready" ? (guardrails.data.list ?? []).filter((g) => g.status === "proposed") : [],
    live: { active: settled?.active ?? [], stalled: settled?.stalled ?? [] },
    verdicts: verdicts.state === "ready" ? verdicts.data : {},
  });
  // A question the person just answered leaves the list at once; the hold keeps it out until the factory confirms.
  const acted = (wi: string): boolean => [`answered:${wi}`, `dropped:${wi}`, `retry:${wi}`].some((k) => k in held);
  const needsShown = needsList.filter((n) => {
    if ("item" in n && n.item !== null && n.item !== undefined && acted(n.item.work_item)) return false;
    if (n.kind === "guardrail" && `guardrail:${n.guardrail.id}` in held) return false;
    return true;
  });
  const guardrailNeeds = needsShown.filter((n) => n.kind === "guardrail").length;
  const countedRequestIds = new Set<string>(
    needsShown
      .filter((n) => n.kind !== "guardrail")
      .map((n) => ("item" in n && n.item ? n.item.work_item : n.kind === "review" ? `pr:${n.pull.number}` : "")),
  );
  const v2BlockedOrReview = (stateData?.open_items ?? []).filter(
    (item) => (item.status === "blocked" || item.status === "pr_open") && !countedRequestIds.has(item.id) && !acted(item.id),
  );
  const needs = needsShown.filter((n) => n.kind !== "guardrail").length + v2BlockedOrReview.length;
  const blockedCount =
    needsShown.filter((n) => n.kind === "blocked").length +
    v2BlockedOrReview.filter((item) => item.status === "blocked").length;
  const signals = signalsFrom(needsShown, mergedActiveLive);
  useAttentionSignals(needsShown.map(needSignal), mergedActiveLive.map((l) => ({ id: `run:${l.work_item}`, title: l.work_item })));
  const ready =
    [index, ledger, factoryState, liveRaw, pulls, issues].every((r) => r.state !== "loading") && settled !== null && (verdictIds.length === 0 || verdicts.state !== "loading");

  if (client === null) {
    return (
      <div className="boot" aria-busy="true">
        <span className="brand">
          <Mark />
          Software Factory
        </span>
      </div>
    );
  }

  const app: App = {
    repo: session.repo, demo, client, version, bump, index, ledger, factoryState, liveStreams, live, stalled: settled?.stalled ?? [], needs: needsShown, signals, ready, pulls, issues, guardrails, settings, installed,
    toast, act, held: (key) => key in held, heldAll: held, ask, compose: (draft) => router.push(draft?.title ? `/?new=1&prefill=${encodeURIComponent(draft.title)}` : "/?new=1"),
    pendingRequests, recordSentRequest,
  };

  return (
    <AppProvider value={app}>
      <div className={isChatPage ? "app-chat-frame" : "app-page-frame"}>
        <a className="skip" href="#content">
          Skip to the page
        </a>
        <TopBar repo={session.repo} repos={session.repos ?? [session.repo]} needs={needs} guardrailNeeds={guardrailNeeds} blocked={blockedCount} demo={demo} repoNote={switching} onPalette={() => setPalette(true)} onSignOut={onSignOut} onUseRepo={onSwitch} />
        {(demo || linkRepo !== null) && (
          <div className="notes">
            {demo && (
              <p className="note">
                This is a demo with made-up records. Nothing here is saved, and nothing is sent to GitHub.{" "}
                <button className="link" type="button" onClick={onSignOut}>
                  Leave the demo
                </button>
              </p>
            )}
            {linkRepo !== null && !demo && (
              <p className="note">
                <span>
                  This link is for <b>{linkRepo}</b>. You are connected to <b>{session.repo}</b>.
                </span>
                <button className="btn small" type="button" onClick={() => onSwitch(linkRepo)}>
                  Switch to it
                </button>
                <button className="btn small quiet" type="button" onClick={onStay}>
                  Stay here
                </button>
                {switching !== null && <span className="warn">{switching}</span>}
              </p>
            )}
          </div>
        )}
        <UpdateBanner />
        <div id="content">{children}</div>
        {!isChatPage && (
          <footer className="foot">
            <BrandCredit />
            <BuildStamp />
          </footer>
        )}
      </div>
      {palette && <Palette onClose={() => setPalette(false)} />}
      {layer}
    </AppProvider>
  );
}

/**
 * The footer's build stamp: the short commit this page was built from, linked to that commit.
 *
 * Without it a person cannot tell a stale deploy from a current one. A local build has no commit and
 * reads "dev", unlinked.
 */
function BuildStamp() {
  const sha = process.env["NEXT_PUBLIC_BUILD_SHA"] ?? "dev";
  const short = sha.slice(0, 7);
  return sha === "dev" ? (
    <small className="muted" title="A local build">Build dev</small>
  ) : (
    <small className="muted">
      Build{" "}
      <a href={`https://github.com/ChampPhil/build-software-factory/commit/${sha}`} target="_blank" rel="noopener noreferrer" title="The commit this page was built from">
        <code>{short}</code>
      </a>
    </small>
  );
}

function TopBar({
  repo, repos, needs, guardrailNeeds, blocked, demo, repoNote, onPalette, onSignOut, onUseRepo,
}: {
  repo: string;
  repos: readonly string[];
  needs: number;
  guardrailNeeds: number;
  /** How many requests the factory is holding. */
  blocked: number;
  demo: boolean;
  repoNote: string | null;
  onPalette: () => void;
  onSignOut: () => void;
  onUseRepo: (repo: string) => void;
}) {
  const path = usePathname();
  const here = sectionOf(path);
  const [owner, name] = repo.split("/");
  const [menu, setMenu] = useState(false);
  const wrap = useRef<HTMLDivElement>(null);
  const avatar = useRef<HTMLButtonElement>(null);
  const [adding, setAdding] = useState(false);
  const [draft, setDraft] = useState("");
  const [theme, setTheme] = useState<Theme>("system");
  useEffect(() => setTheme(readTheme()), []);
  // The account menu behaves like a menu: Escape closes it and gives focus back to the avatar, the arrow keys
  // move between its items, and a press anywhere outside closes it without covering the header buttons.
  useEffect(() => {
    if (!menu) return;
    const items = (): HTMLElement[] => Array.from(wrap.current?.querySelectorAll<HTMLElement>('[role="menuitem"], .pop input, .pop button') ?? []);
    items()[0]?.focus();
    const key = (e: KeyboardEvent): void => {
      if (e.key === "Escape") {
        setMenu(false);
        avatar.current?.focus();
      } else if (e.key === "ArrowDown" || e.key === "ArrowUp") {
        const all = items();
        if (all.length === 0) return;
        e.preventDefault();
        const at = all.indexOf(document.activeElement as HTMLElement);
        all[(at + (e.key === "ArrowDown" ? 1 : -1) + all.length) % all.length]?.focus();
      }
    };
    const away = (e: MouseEvent): void => {
      if (wrap.current !== null && !wrap.current.contains(e.target as Node)) setMenu(false);
    };
    document.addEventListener("keydown", key);
    document.addEventListener("mousedown", away);
    return () => {
      document.removeEventListener("keydown", key);
      document.removeEventListener("mousedown", away);
    };
  }, [menu]);
  // On a phone the six sections do not all fit; keep the current one in view so the scrolling nav never opens on a hidden page.
  useEffect(() => {
    document.querySelector<HTMLElement>(".nav [aria-current=\"page\"]")?.scrollIntoView({ inline: "center", block: "nearest" });
  }, [path]);
  const shownName = repoBarLabel(name ?? "");

  return (
    <header className="top">
      <div className="top-in">
        <Link className="repo" href="/" aria-label={`${repo}, Chief of Staff`}>
          <Mark />
          <span>
            <span className="repo-name" title={name}>{shownName}</span>
            <small>{owner}</small>
          </span>
        </Link>
        <nav className="nav" aria-label="Main">
          {NAV.map((n) => (
            <Link key={n.href} href={n.href} {...(here === n.href ? { "aria-current": "page" as const } : {})}>
              {n.label}
              {n.href === "/requests/" && needs > 0 && (
                <span className="count" aria-label={`${needs} waiting on you`}>
                  {needs}
                </span>
              )}
              {n.href === "/guardrails/" && guardrailNeeds > 0 && (
                <span className="count" aria-label={`${guardrailNeeds} proposed guardrails`}>
                  {guardrailNeeds}
                </span>
              )}
            </Link>
          ))}
        </nav>
        <span className="gap" />
        {blockedIndicator(blocked) !== null && (
          <Link className="blocked-flag" href="/requests/?filter=needs" title="Open Requests, where each block says what clears it" aria-label={blockedIndicator(blocked) ?? undefined}>
            <span className="long">{blockedIndicator(blocked)}</span>
            <span className="short">{blocked} blocked</span>
          </Link>
        )}
        <button className="btn search" type="button" onClick={onPalette}>
          <SearchIcon />
          <span className="lbl">Search or do anything</span>
          <kbd>/</kbd>
        </button>
        <div className="menu-wrap" ref={wrap}>
          <button ref={avatar} className="avatar" type="button" aria-haspopup="menu" aria-expanded={menu} aria-label="Your account and settings" onClick={() => setMenu((m) => !m)}>
            {(owner ?? "?").slice(0, 2).toUpperCase()}
            <Chev />
          </button>
          {menu && (
            <>
              <div className="pop" role="menu">
                <p className="muted small">Connected to <b>{repo}</b></p>
                {!demo && (
                  <div className="repo-switch" role="group" aria-label="Connected repositories">
                    {repos.map((r) => (
                      <button key={r} type="button" role="menuitem" onClick={() => onUseRepo(r)} aria-current={r === repo ? "true" : undefined}>
                        {r}
                        {r === repo && <span>Showing</span>}
                      </button>
                    ))}
                    {adding ? (
                      <form
                        className="connect"
                        onSubmit={(e) => {
                          e.preventDefault();
                          onUseRepo(draft);
                        }}
                      >
                        <input
                          className="field"
                          aria-label="Repository to connect, as owner/name"
                          placeholder="owner/name"
                          value={draft}
                          onChange={(e) => setDraft(e.target.value)}
                        />
                        <button className="btn small" type="submit">Connect</button>
                      </form>
                    ) : (
                      <button type="button" role="menuitem" onClick={() => setAdding(true)}>
                        Connect another repository
                      </button>
                    )}
                    {repoNote !== null && <p className="warn">{repoNote}</p>}
                  </div>
                )}
                <div className="theme-pick" role="radiogroup" aria-label="Appearance">
                  {(["system", "light", "dark"] as const).map((t) => (
                    <label key={t}>
                      <input
                        type="radio"
                        name="theme"
                        checked={theme === t}
                        onChange={() => {
                          setTheme(t);
                          applyTheme(t);
                          try { window.localStorage.setItem(THEME_KEY, t); } catch { /* private mode: it lasts this visit */ }
                        }}
                      />
                      {t === "system" ? "Auto" : t === "light" ? "Light" : "Dark"}
                    </label>
                  ))}
                </div>
                <hr />
                {!demo && (
                  <a className="out" role="menuitem" href={`https://github.com/${repo}`} target="_blank" rel="noopener noreferrer">
                    The repository on GitHub
                  </a>
                )}
                <a className="out" role="menuitem" href="https://github.com/ChampPhil/build-software-factory#readme" target="_blank" rel="noopener noreferrer">
                  How the factory works
                </a>
                <hr />
                <button type="button" role="menuitem" onClick={onSignOut}>
                  {demo ? "Leave the demo" : "Sign out"}
                </button>
              </div>
            </>
          )}
        </div>
      </div>
    </header>
  );
}

/**
 * Search or do anything: every page, every action that needs no context, and
 * every request by its title or number. The quickest way to anything for a
 * person who knows what they want.
 */
function Palette({ onClose }: { onClose: () => void }) {
  const app = useApp();
  const router = useRouter();
  const [q, setQ] = useState("");
  const [at, setAt] = useState(0);
  const ledger = app.ledger.state === "ready" ? app.ledger.data : null;
  const docs = useWorkItems(app.client, requestIds(ledger, 60));
  const requests = requestsFrom(
    ledger,
    docs.state === "ready" ? docs.data : {},
    app.issues.state === "ready" ? app.issues.data : [],
    app.pendingRequests,
  );

  type Entry = { label: string; hint: string; run: () => void };
  const go = (href: string) => () => {
    onClose();
    router.push(href);
  };
  const entries: Entry[] = [
    { label: "New chat", hint: "Talk to Chief of Staff", run: go("/?new=1") },
    ...NAV.map((n) => ({ label: n.label, hint: "Page", run: go(n.href) })),
    { label: "Settings", hint: "Factory", run: go("/factory/#settings") },
    { label: "Standing goals", hint: "Factory", run: go("/factory/#goals") },
    { label: "Workflows", hint: "Factory", run: go("/factory/#workflows") },
    { label: "Guardrails waiting for you", hint: "Guardrails", run: go("/guardrails/") },
    ...requests.map((r) => ({
      label: r.title,
      hint: `${r.issue === null ? r.id : `#${r.issue}`}, ${statusName(r.status).toLowerCase()}`,
      run: go(r.pending !== undefined && r.issue !== null ? `/request/?issue=${r.issue}&tab=talk` : `/request/?id=${encodeURIComponent(r.id)}`),
    })),
  ];
  const needle = q.trim().toLowerCase();
  const shown = (needle === "" ? entries.slice(0, 12) : entries.filter((e) => `${e.label} ${e.hint}`.toLowerCase().includes(needle.replace(/^#/, "")))).slice(0, 14);
  const pick = shown[Math.min(at, shown.length - 1)];

  return (
    <Dialog onClose={onClose} size="pal" label="Search or do anything">
      <div className="palette">
        <input
          className="field"
          data-autofocus
          value={q}
          placeholder="Search requests, pages and actions"
          aria-label="Search or do anything"
          aria-controls="pal-list"
          onChange={(e) => {
            setQ(e.target.value);
            setAt(0);
          }}
          onKeyDown={(e) => {
            if (e.key === "ArrowDown") { e.preventDefault(); setAt((a) => Math.min(a + 1, shown.length - 1)); }
            if (e.key === "ArrowUp") { e.preventDefault(); setAt((a) => Math.max(a - 1, 0)); }
            if (e.key === "Enter" && pick !== undefined) { e.preventDefault(); pick.run(); }
          }}
        />
        <ul id="pal-list" role="listbox" aria-label="Results">
          {shown.map((e, i) => (
            <li key={`${e.label}-${i}`} role="option" aria-selected={i === Math.min(at, shown.length - 1)} onClick={e.run} onMouseEnter={() => setAt(i)}>
              {e.label}
              <span>{e.hint}</span>
            </li>
          ))}
          {shown.length === 0 && <li className="muted" aria-disabled="true">Nothing matches. Press Escape to close.</li>}
        </ul>
        <p className="muted small">Arrow keys to move, Enter to open, Escape to close.</p>
      </div>
    </Dialog>
  );
}
