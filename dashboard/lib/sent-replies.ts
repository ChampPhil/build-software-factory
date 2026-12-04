"use client";

/**
 * Replies a person sent from this browser, by issue, so every place that
 * shows the conversation shows them at once: an answer typed on the Briefing
 * appears in the request's conversation without waiting for GitHub or the
 * factory to echo it. Each is dropped once the conversation shows the copy
 * the factory recorded. Kept for the tab's life only.
 */
import { useSyncExternalStore } from "react";

export interface SentReply {
  readonly issue: number;
  readonly text: string;
  readonly at: string;
}

const KEY = "bsf:sent-replies";
const listeners = new Set<() => void>();
let cache: readonly SentReply[] | null = null;

function read(): readonly SentReply[] {
  if (cache !== null) return cache;
  try {
    const raw = typeof window === "undefined" ? null : window.sessionStorage.getItem(KEY);
    cache = raw === null ? [] : (JSON.parse(raw) as SentReply[]);
  } catch {
    cache = [];
  }
  return cache;
}

function write(next: readonly SentReply[]): void {
  cache = next;
  try {
    window.sessionStorage.setItem(KEY, JSON.stringify(next));
  } catch {
    /* private mode: the in-memory copy still serves this page */
  }
  for (const l of listeners) l();
}

export function recordSentReply(issue: number, text: string, at: string = new Date().toISOString()): void {
  write([...read(), { issue, text: text.trim(), at }]);
}

export function forgetSentReply(issue: number, text: string): void {
  const t = text.trim();
  write(read().filter((r) => !(r.issue === issue && r.text === t)));
}

const EMPTY: readonly SentReply[] = [];

export function useSentReplies(issue: number | null): readonly SentReply[] {
  const all = useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    read,
    () => EMPTY,
  );
  return issue === null ? EMPTY : all.filter((r) => r.issue === issue);
}
