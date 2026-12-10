import { spawnSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Dependency, Probe, SandboxManifest } from "./sandbox.js";

/**
 * Proof that the sandbox matches the app: a signed-in session minted without
 * the identity provider, and one request per dependency that succeeds only
 * when that dependency's stand-in works.
 *
 * A sandbox whose app answers at `/` can still be useless: every page behind
 * sign-in redirects away, the database is unreachable, the stubbed API is
 * never called. The trial runs these probes, so setup cannot claim what it
 * did not see, and the freeze records whatever failed as not exercised.
 */

export interface SessionCookie {
  readonly name: string;
  readonly value: string;
  readonly path?: string;
  readonly httpOnly?: boolean;
  readonly secure?: boolean;
  readonly sameSite?: "Strict" | "Lax" | "None";
  readonly expires?: number;
}

export type Minted =
  | { readonly ok: true; readonly cookies: readonly SessionCookie[]; readonly detail: string }
  | {
      readonly ok: false;
      readonly cookies: readonly [];
      readonly detail: string;
      /** Cookies the command printed before it failed, which the runner uses to look at the pages. */
      readonly printed?: readonly SessionCookie[];
    };

/** Parse what a sign_in command printed. The JSON may follow other output. */
export function parseSession(stdout: string): readonly SessionCookie[] | string {
  // Tools print their own lines first; the JSON is the object that holds
  // "cookies", up to the last closing brace.
  const key = stdout.search(/\{\s*"cookies"/);
  const start = key >= 0 ? key : stdout.indexOf("{");
  const end = stdout.lastIndexOf("}");
  let doc: unknown;
  try {
    doc = JSON.parse(start >= 0 && end > start ? stdout.slice(start, end + 1) : stdout);
  } catch (e) {
    return `the command did not print {"cookies": [...]} as JSON: ${(e as Error).message}`;
  }
  const cookies = (doc as { cookies?: unknown } | null)?.cookies;
  if (!Array.isArray(cookies) || cookies.length === 0) return "the command printed no cookies";
  const out: SessionCookie[] = [];
  for (const c of cookies as Record<string, unknown>[]) {
    if (typeof c["name"] !== "string" || c["name"] === "" || typeof c["value"] !== "string") {
      return "every cookie needs a name and a string value";
    }
    const same = c["sameSite"];
    out.push({
      name: c["name"],
      value: c["value"],
      ...(typeof c["path"] === "string" ? { path: c["path"] } : {}),
      ...(typeof c["httpOnly"] === "boolean" ? { httpOnly: c["httpOnly"] } : {}),
      ...(typeof c["secure"] === "boolean" ? { secure: c["secure"] } : {}),
      ...(same === "Strict" || same === "Lax" || same === "None" ? { sameSite: same } : {}),
      ...(typeof c["expires"] === "number" ? { expires: c["expires"] } : {}),
    });
  }
  return out;
}

/** Run the manifest's sign_in command in the sandbox's environment. */
export function mintSession(
  m: SandboxManifest,
  workspace: string,
  env: Record<string, string>,
  run: (command: string) => { status: number | null; stdout: string; stderr: string } = (command) => {
    const r = spawnSync("bash", ["-c", command], { cwd: workspace, env, encoding: "utf8", timeout: 120_000, maxBuffer: 8 * 1024 * 1024 });
    return { status: r.status, stdout: r.stdout ?? "", stderr: r.stderr ?? "" };
  },
): Minted {
  if (m.sign_in === undefined) return { ok: false, cookies: [], detail: "the manifest declares no sign_in" };
  const r = run(m.sign_in.command);
  if (r.status !== 0) {
    const partial = parseSession(r.stdout);
    return {
      ok: false,
      cookies: [],
      detail: `sign_in exited ${String(r.status)}: ${`${r.stdout}\n${r.stderr}`.trim().split("\n").slice(-15).join("\n")}`,
      ...(typeof partial === "string" ? {} : { printed: partial }),
    };
  }
  const parsed = parseSession(r.stdout);
  if (typeof parsed === "string") return { ok: false, cookies: [], detail: parsed };
  return { ok: true, cookies: parsed, detail: `minted ${parsed.length} cookie(s): ${parsed.map((c) => c.name).join(", ")}` };
}

export function cookieHeader(cookies: readonly SessionCookie[]): string {
  return cookies.map((c) => `${c.name}=${c.value}`).join("; ");
}

/** Playwright storage state for a browser that reaches the app at `host`. */
export function storageState(cookies: readonly SessionCookie[], host: string): unknown {
  return {
    cookies: cookies.map((c) => ({
      name: c.name,
      value: c.value,
      domain: host,
      path: c.path ?? "/",
      expires: c.expires ?? -1,
      httpOnly: c.httpOnly ?? true,
      // The roles reach the app over plain http; a Secure cookie would never be sent.
      secure: false,
      sameSite: c.sameSite ?? "Lax",
    })),
    origins: [],
  };
}

/**
 * Classification of a dependency probe outcome during a sandbox trial.
 *
 * Distinguishes verified HTTP probes (`ok`), build-time stand-ins verified by
 * the build step (`build_verified`), explicitly justified non-exercised entries
 * (`inert`), missing probes on runtime dependencies (`missing_probe`), and
 * failed runtime HTTP probes (`failed`).
 */
export type ProbeStatus = "ok" | "build_verified" | "inert" | "missing_probe" | "failed";

/**
 * Result of executing or classifying one dependency probe during a trial.
 *
 * @property dependency Name of the dependency entry from `manifest.dependencies`.
 * @property path App path or loopback service URL probed (empty for inert/build-only entries).
 * @property signed_in Whether the minted session cookie was sent on the request.
 * @property ok True when the dependency satisfies Stage 1 trial proof (`ok`, `build_verified`, or justified `inert`).
 * @property status Granular outcome status so freeze & diagnostics distinguish proven vs inert vs failed.
 * @property detail Human-readable evidence or failure summary.
 */
export interface ProbeOutcome {
  readonly dependency: string;
  readonly path: string;
  readonly signed_in: boolean;
  readonly ok: boolean;
  readonly status?: ProbeStatus;
  readonly detail: string;
}

type Fetcher = (url: string, init: { method: string; headers: Record<string, string>; body?: string }) => Promise<{
  status: number;
  location: string | null;
  text: () => Promise<string>;
}>;

const defaultFetch: Fetcher = async (url, init) => {
  const r = await fetch(url, { ...init, redirect: "manual", signal: AbortSignal.timeout(30_000) });
  return { status: r.status, location: r.headers.get("location"), text: () => r.text() };
};

function samePath(a: string, b: string): boolean {
  const norm = (p: string): string => (p.length > 1 ? p.replace(/\/+$/, "") : p);
  return norm(a) === norm(b);
}

/**
 * Determine whether a `probe: null` stub dependency is a pure build-time
 * stand-in (no runtime server command or port), which is already verified when
 * `commands.build` succeeds.
 *
 * @param m The sandbox manifest declaring stubs and dependencies.
 * @param dep The dependency entry with `stand_in === "stub"` and `probe === null`.
 * @returns True when the manifest declares at least one build-only stub (no `command` and no `port`).
 */
function isBuildOnlyStub(m: SandboxManifest, dep: Dependency): boolean {
  if (dep.stand_in !== "stub") return false;
  const stubs = m.stubs ?? [];
  const buildOnlyStubs = stubs.filter((s) => s.start === undefined && s.port === undefined);
  if (buildOnlyStubs.length === 0) return false;
  // If every stub is build-only, or one matches the dependency name/replaces, treat as build-verified.
  if (buildOnlyStubs.length === stubs.length) return true;
  const needle = dep.name.toLowerCase();
  return buildOnlyStubs.some((s) => {
    const hay = `${s.name} ${s.replaces ?? ""}`.toLowerCase();
    return needle.split(/[^a-z0-9]+/).some((tok) => tok.length >= 4 && hay.includes(tok));
  });
}

/**
 * Execute one HTTP dependency probe against either the running app (`probe.path`)
 * or a loopback service port (`probe.url`).
 *
 * Follows redirects strictly within the target's own origin. Passes when the
 * final response is HTTP 2xx at the exact target path (no 401/403, no redirect
 * off-origin or to a login route) and contains `expect_text` when configured.
 *
 * @param appUrl Base URL of the running application.
 * @param dep Dependency declaration being verified.
 * @param probe Probe specification (`path` or loopback `url`).
 * @param cookies Minted session cookies from `sign_in` (sent when `probe.signed_in` is true).
 * @param fetcher Injectable HTTP fetch implementation for testing.
 * @returns Structured `ProbeOutcome` with pass/fail status and detail.
 */
export async function runProbe(
  appUrl: string,
  dep: Dependency,
  probe: Probe,
  cookies: readonly SessionCookie[],
  fetcher: Fetcher = defaultFetch,
): Promise<ProbeOutcome> {
  const probeTargetLabel = probe.url ?? probe.path ?? "";
  const base = { dependency: dep.name, path: probeTargetLabel, signed_in: probe.signed_in };
  if (probe.url === undefined && (probe.path === undefined || probe.path.trim() === "")) {
    return { ...base, ok: false, status: "failed", detail: "probe must specify either path or loopback url" };
  }
  if (probe.signed_in && cookies.length === 0) {
    return { ...base, ok: false, status: "failed", detail: "needs a signed-in session, and sign_in minted none" };
  }
  let target: URL;
  let origin: string;
  if (probe.url !== undefined) {
    try {
      target = new URL(probe.url);
    } catch {
      return { ...base, ok: false, status: "failed", detail: `invalid probe url: ${probe.url}` };
    }
    if ((target.hostname !== "127.0.0.1" && target.hostname !== "localhost") || target.port === "") {
      return { ...base, ok: false, status: "failed", detail: `probe url must target localhost or 127.0.0.1 with an explicit port: ${probe.url}` };
    }
    origin = target.origin;
  } else {
    if (appUrl.trim() === "") {
      return { ...base, ok: false, status: "failed", detail: "this probe names a path, but this product has no web address; name the full local address of the service instead" };
    }
    origin = new URL(appUrl).origin;
    target = new URL(probe.path!, origin);
  }
  let url = target.toString();
  let method = probe.method ?? "GET";
  let body = probe.body;
  for (let hop = 0; hop < 6; hop++) {
    const headers: Record<string, string> = {};
    if (probe.signed_in) headers["cookie"] = cookieHeader(cookies);
    if (body !== undefined) headers["content-type"] = probe.content_type ?? "application/json";
    let r: Awaited<ReturnType<Fetcher>>;
    try {
      r = await fetcher(url, { method, headers, ...(body === undefined ? {} : { body }) });
    } catch (e) {
      return { ...base, ok: false, status: "failed", detail: `${method} ${url}: ${(e as Error).message}` };
    }
    if (r.status >= 300 && r.status < 400 && r.location !== null) {
      const next = new URL(r.location, url);
      if (next.origin !== origin) return { ...base, ok: false, status: "failed", detail: `redirected off the app to ${next.origin}${next.pathname}` };
      url = next.toString();
      // A 303, or a 301/302 after a POST, is a GET from here on, as browsers do.
      if (r.status === 303 || method === "POST") { method = "GET"; body = undefined; }
      continue;
    }
    const finalPath = new URL(url).pathname;
    if (r.status < 200 || r.status >= 300) {
      const text = await r.text().catch(() => "");
      return { ...base, ok: false, status: "failed", detail: `${finalPath} answered ${r.status}: ${text.replace(/\s+/g, " ").slice(0, 300)}` };
    }
    if (!samePath(finalPath, target.pathname)) {
      return { ...base, ok: false, status: "failed", detail: `ended at ${finalPath} instead of ${target.pathname}${probe.signed_in ? " (the session was not accepted)" : ""}` };
    }
    if (probe.expect_text !== undefined) {
      const text = await r.text().catch(() => "");
      if (!text.includes(probe.expect_text)) return { ...base, ok: false, status: "failed", detail: `${finalPath} answered ${r.status} without "${probe.expect_text}"` };
    }
    return {
      ...base,
      ok: true,
      status: "ok",
      detail: `${probe.method ?? "GET"} ${probeTargetLabel} answered ${r.status}${probe.expect_text === undefined ? "" : ` with "${probe.expect_text}"`}`,
    };
  }
  return { ...base, ok: false, status: "failed", detail: "too many redirects" };
}

/**
 * Run every dependency probe declared in `m.dependencies`, in order.
 *
 * Justified `inert` entries and build-only stubs (no runtime server/port,
 * already verified by `commands.build`) do not fail Stage 1 proof; runtime
 * services, sessions, test_mode integrations, and runtime stubs MUST declare
 * a working probe (`path` or loopback `url`).
 *
 * @param m Validated sandbox manifest.
 * @param appUrl Running application base URL.
 * @param cookies Minted session cookies from `sign_in`.
 * @param fetcher Optional injectable HTTP fetcher for testing.
 * @returns Ordered list of `ProbeOutcome` entries.
 */
export async function runProbes(
  m: SandboxManifest,
  appUrl: string,
  cookies: readonly SessionCookie[],
  fetcher?: Fetcher,
): Promise<readonly ProbeOutcome[]> {
  const out: ProbeOutcome[] = [];
  for (const d of m.dependencies ?? []) {
    if (d.stand_in === "inert") {
      out.push({
        dependency: d.name,
        path: "",
        signed_in: false,
        ok: true,
        status: "inert",
        detail: "inert: declared not exercised",
      });
      continue;
    }
    if (d.probe === null) {
      const buildOnly = isBuildOnlyStub(m, d);
      out.push({
        dependency: d.name,
        path: "",
        signed_in: false,
        ok: buildOnly,
        status: buildOnly ? "build_verified" : "missing_probe",
        detail: buildOnly
          ? "build-time stand-in verified by build step"
          : "runtime dependency must declare a probe (app path or loopback service url)",
      });
      continue;
    }
    out.push(await runProbe(appUrl, d, d.probe, cookies, fetcher));
  }
  return out;
}

/**
 * What the runner saw at one address after a sign-in failed.
 *
 * url: the address it opened.
 * status: the last HTTP status, or null when nothing answered.
 * final_url: where the redirects ended, or null when nothing answered.
 * title: the page title, or null when the page has none.
 * text: the first 500 characters of the page's visible text.
 * screenshot: the PNG of what a browser showed there, or null when none could be taken.
 * error: why the address could not be opened, when it could not.
 */
export interface PageLook {
  readonly url: string;
  readonly status: number | null;
  readonly final_url: string | null;
  readonly title: string | null;
  readonly text: string;
  readonly screenshot: string | null;
  readonly error?: string;
}

/**
 * The visible text of an HTML page: scripts, styles and tags removed, entities and whitespace collapsed.
 *
 * html: the page source.
 * Returns the text, trimmed.
 */
export function visibleText(html: string): string {
  return html
    .replace(/<(script|style|noscript|template)\b[\s\S]*?<\/\1>/gi, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/g, " ")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&amp;/g, "&")
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * Open each address with whatever cookies the sign-in printed and record what came back.
 *
 * Redirects are followed by hand so the final address is known. The page is
 * also captured by a browser with the same cookies, so the person sees the
 * form or error the sign-in was stuck on. Nothing here names a vendor.
 *
 * opts.appUrl: the app's address; each path is resolved against it.
 * opts.paths: paths to open, the app's own first.
 * opts.cookies: the cookies to send, possibly none.
 * opts.dir: where the screenshots and the storage state go.
 * opts.screenshot: takes a screenshot of a URL into a file with a storage state loaded.
 * opts.fetcher: test seam for HTTP.
 * Returns one look per path, also written to `diagnosis.json` in `opts.dir`.
 */
export async function lookAtPages(opts: {
  readonly appUrl: string;
  readonly paths: readonly string[];
  readonly cookies: readonly SessionCookie[];
  readonly dir: string;
  readonly screenshot?: (url: string, file: string, storage: string | null) => boolean;
  readonly fetcher?: Fetcher;
}): Promise<PageLook[]> {
  const fetcher = opts.fetcher ?? defaultFetch;
  mkdirSync(opts.dir, { recursive: true });
  const origin = new URL(opts.appUrl);
  let storage: string | null = null;
  if (opts.cookies.length > 0) {
    storage = join(opts.dir, "printed-session.json");
    writeFileSync(storage, `${JSON.stringify(storageState(opts.cookies, origin.hostname), null, 2)}\n`);
  }
  const out: PageLook[] = [];
  for (const [i, path] of opts.paths.entries()) {
    const start = new URL(path, opts.appUrl).toString();
    let url = start;
    let status: number | null = null;
    let body = "";
    let error: string | undefined;
    try {
      for (let hop = 0; hop < 10; hop++) {
        const headers: Record<string, string> = opts.cookies.length > 0 ? { cookie: cookieHeader(opts.cookies) } : {};
        const r = await fetcher(url, { method: "GET", headers });
        status = r.status;
        if (r.status >= 300 && r.status < 400 && r.location !== null) {
          url = new URL(r.location, url).toString();
          // Off the app: the address is the finding; its page is not fetched.
          if (new URL(url).origin !== origin.origin) break;
          continue;
        }
        body = await r.text().catch(() => "");
        break;
      }
    } catch (e) {
      error = (e as Error).message;
    }
    const titled = /<title[^>]*>([\s\S]*?)<\/title>/i.exec(body);
    const file = join(opts.dir, `look-${i + 1}.png`);
    let shot: string | null = null;
    if (status !== null && opts.screenshot !== undefined) {
      try {
        if (opts.screenshot(start, file, storage)) shot = file;
      } catch {
        /* the look still has the text */
      }
    }
    out.push({
      url: start,
      status,
      final_url: status === null ? null : url,
      title: titled === null ? null : visibleText(titled[1] ?? "") || null,
      text: visibleText(body).slice(0, 500),
      screenshot: shot,
      ...(error === undefined ? {} : { error }),
    });
  }
  writeFileSync(join(opts.dir, "diagnosis.json"), `${JSON.stringify(out, null, 2)}\n`);
  return out;
}

/** Whether a trial's proof is complete: sign-in worked if declared, and every probe satisfied Stage 1 verification. */
export function proofComplete(t: { readonly sign_in?: { readonly ok: boolean }; readonly probes?: readonly ProbeOutcome[] }): boolean {
  return (t.sign_in?.ok ?? true) && (t.probes ?? []).every((p) => p.ok);
}
