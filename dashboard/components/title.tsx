"use client";

import { useEffect } from "react";
import { useAppOrNull } from "@/components/app";
import { tabTitle } from "@/lib/tab-title";

/**
 * Names the browser tab after the repository and the page the person is on, for example "(1) my-repo · Briefing".
 *
 * Every page is a client component under one layout, so the layout's single title would otherwise
 * be shared by Briefing, Requests, a request, Runs and the rest, and ten open tabs would all read the
 * same. A page calls this once with its own name; a count such as `(2) Briefing` shows what needs
 * attention even when the tab is in the background.
 *
 * name: the page's name, for example "Requests" or "#71 Update the loading screens". Empty keeps the previous title.
 */
export function useTitle(name: string): void {
  const repo = useAppOrNull()?.repo ?? null;
  useEffect(() => {
    if (name.trim() === "") return;
    const want = tabTitle(repo, name);
    document.title = want;
    // React puts the layout's own title back when a route commits, which can land after this effect; hold ours until the page goes.
    const el = document.querySelector("title");
    if (el === null) return;
    const watch = new MutationObserver(() => {
      if (document.title !== want) document.title = want;
    });
    watch.observe(el, { childList: true, characterData: true, subtree: true });
    return () => watch.disconnect();
  }, [name, repo]);
}
