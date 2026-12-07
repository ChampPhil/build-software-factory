/**
 * The browser tab's title: the count waiting on the person, the repository, then the page.
 *
 * Purpose:
 *   Several factories and several pages are open at once. A tab that reads only the product's name
 *   says nothing about which is which, so the tab says where you are: "(1) my-repo · Briefing".
 *   The count in front is deliberate: it is how many things wait on the person.
 *
 * tabTitle(repo, name): repo is "owner/name" or null before a repository is connected; name is the
 * page's own name, optionally starting with its "(n) " count.
 */

/** What stands in for the repository when none is connected yet. */
const PRODUCT = "Software Factory";

export function tabTitle(repo: string | null, name: string): string {
  const m = /^(\(\d+\+?\) )?([\s\S]*)$/.exec(name.trim());
  const count = m?.[1] ?? "";
  const page = (m?.[2] ?? "").trim();
  const where = (repo ?? "").split("/").pop()?.trim() ?? "";
  return `${count}${where === "" ? PRODUCT : where} · ${page}`;
}
