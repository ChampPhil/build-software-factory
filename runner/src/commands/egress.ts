/**
 * egress.ts — the hosts the firewall refused, read from its own log.
 *
 * WHY THIS EXISTS
 *
 * The walkthrough runs behind gh-aw's firewall, which writes one JSON line
 * per connection to `audit.jsonl` and is uploaded with every run. Nothing
 * read it, so a blocked host was found one boot at a time, by the agent
 * noticing a missing logo, or not at all: the passing boot of one setup had
 * 47 refused connections to four hosts its report never named. This reads
 * the log, counts the refused hosts, and suggests a wildcard where sibling
 * subdomains (random-named ones in particular) were refused.
 *
 * Hosts are never added to the recipe here. Each one widens what the agent's
 * container can reach, so adding one stays the setup agent's decision.
 */

import { existsSync, readFileSync } from "node:fs";

/** One refused host and how many connections to it were refused. */
export interface DeniedHost {
  readonly host: string;
  readonly count: number;
}

/** A wildcard that covers two or more refused hosts differing only in their first label. */
export interface WildcardSuggestion {
  readonly pattern: string;
  readonly hosts: readonly string[];
}

/** What the firewall refused, as `bsf sandbox egress` writes it to `egress.json`. */
export interface EgressReport {
  readonly schema: "sandbox-egress/1";
  readonly denied: readonly DeniedHost[];
  readonly wildcards: readonly WildcardSuggestion[];
  /** Lines that were not JSON or named no host; counted, so a format change is visible. */
  readonly unreadable_lines: number;
}

/** The default place gh-aw's firewall writes its connection log inside the agent job. */
export const FIREWALL_AUDIT_LOG = "/tmp/gh-aw/sandbox/firewall/logs/audit.jsonl";

/**
 * A host name with any port removed and lowercased.
 *
 * raw: a host as the log wrote it, possibly `name:port` or `[v6]:port`.
 */
export function bareHost(raw: string): string {
  let h = raw.trim().toLowerCase();
  if (h.startsWith("[")) return h.slice(1, h.indexOf("]") > 0 ? h.indexOf("]") : undefined);
  const colon = h.lastIndexOf(":");
  if (colon > 0 && /^\d+$/.test(h.slice(colon + 1))) h = h.slice(0, colon);
  return h.replace(/\.$/, "");
}

/**
 * Whether a log line records a refused connection.
 *
 * The firewall writes a `decision` such as `TCP_DENIED`. Anything that says
 * denied, blocked or refused counts; the log's exact vocabulary is not ours.
 *
 * entry: one parsed log line.
 */
function isDenied(entry: Record<string, unknown>): boolean {
  const raw = entry["decision"] ?? entry["action"] ?? entry["result"];
  const decision = typeof raw === "string" ? raw.toUpperCase() : "";
  return /DENIED|BLOCK|REFUSE|REJECT/.test(decision);
}

/**
 * Count the refused hosts in the text of an `audit.jsonl`.
 *
 * text: the file's contents, one JSON object per line.
 * Returns the report, hosts sorted by count then name.
 */
export function readDeniedHosts(text: string): EgressReport {
  const counts = new Map<string, number>();
  let unreadable = 0;
  for (const line of text.split(/\r?\n/)) {
    if (line.trim() === "") continue;
    let entry: Record<string, unknown>;
    try {
      entry = JSON.parse(line) as Record<string, unknown>;
    } catch {
      unreadable += 1;
      continue;
    }
    const raw = entry["host"] ?? entry["domain"] ?? entry["sni"];
    if (typeof raw !== "string" || raw.trim() === "") {
      unreadable += 1;
      continue;
    }
    if (!isDenied(entry)) continue;
    const host = bareHost(raw);
    // A bare IP or a single label is not something an allow list names.
    if (/^[\d.]+$/.test(host) || !host.includes(".")) continue;
    counts.set(host, (counts.get(host) ?? 0) + 1);
  }
  const denied = [...counts.entries()]
    .map(([host, count]) => ({ host, count }))
    .sort((a, b) => b.count - a.count || a.host.localeCompare(b.host));
  return { schema: "sandbox-egress/1", denied, wildcards: suggestWildcards(denied.map((d) => d.host)), unreadable_lines: unreadable };
}

/**
 * Wildcards for hosts that differ only in their first label.
 *
 * Two or more refused hosts under the same parent suggest `*.parent`, which
 * gh-aw's allow list accepts. A parent with fewer than two labels (a bare
 * top-level domain) is never suggested.
 *
 * hosts: refused host names.
 */
export function suggestWildcards(hosts: readonly string[]): WildcardSuggestion[] {
  const byParent = new Map<string, string[]>();
  for (const host of hosts) {
    const dot = host.indexOf(".");
    if (dot < 0) continue;
    const parent = host.slice(dot + 1);
    if (!parent.includes(".")) continue;
    byParent.set(parent, [...(byParent.get(parent) ?? []), host]);
  }
  return [...byParent.entries()]
    .filter(([, list]) => list.length >= 2)
    .map(([parent, list]) => ({ pattern: `*.${parent}`, hosts: [...list].sort() }))
    .sort((a, b) => a.pattern.localeCompare(b.pattern));
}

/**
 * Whether an allow-list entry covers a host: equal, or `*.parent` over a subdomain of parent.
 *
 * pattern: an `egress` entry.
 * host: a host name.
 */
export function allowedBy(pattern: string, host: string): boolean {
  const p = pattern.trim().toLowerCase();
  if (p === host) return true;
  if (p.startsWith("*.")) return host.endsWith(p.slice(1));
  return false;
}

/**
 * The refused hosts a recipe has not already allowed.
 *
 * report: what the firewall refused.
 * egress: the manifest's `egress` list.
 */
export function unallowed(report: EgressReport, egress: readonly string[]): DeniedHost[] {
  return report.denied.filter((d) => !egress.some((p) => allowedBy(p, d.host)));
}

/**
 * Read an `audit.jsonl` from disk, or null when there is none.
 *
 * path: the log file.
 */
export function readDeniedHostsFile(path: string): EgressReport | null {
  if (!existsSync(path)) return null;
  try {
    return readDeniedHosts(readFileSync(path, "utf8"));
  } catch {
    return null;
  }
}

/**
 * The readable table of an egress report.
 *
 * report: what the firewall refused.
 * egress: the manifest's `egress`, to mark hosts already allowed.
 */
export function formatEgress(report: EgressReport, egress: readonly string[] = []): string[] {
  if (report.denied.length === 0) return ["the firewall refused no host"];
  const width = Math.max(4, ...report.denied.map((d) => d.host.length));
  const lines = [`the firewall refused ${report.denied.length} host(s):`];
  for (const d of report.denied) {
    const note = egress.some((p) => allowedBy(p, d.host)) ? "  (already in egress)" : "";
    lines.push(`  ${d.host.padEnd(width)}  ${String(d.count).padStart(5)}${note}`);
  }
  for (const w of report.wildcards) lines.push(`  wildcard ${w.pattern} would cover ${w.hosts.join(", ")}`);
  lines.push("Each host is a decision for the recipe: add it to egress if the app needs it, or to egress_refused as {\"host\", \"seen_by_person\"} if it stays refused (the browser's own background traffic always does).");
  return lines;
}
