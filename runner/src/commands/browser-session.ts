/**
 * browser-session.ts — `bsf sandbox browser session`: sign in with a real
 * browser and print the cookies in the sign-in format.
 *
 * WHY THIS EXISTS
 *
 * A recipe whose app signs in through a page had to carry its own code to
 * find Chrome, install `playwright-core` into a temp folder on every mint,
 * open the page and print cookies. When it timed out, nobody saw the page it
 * was stuck on. This helper does the generic part once: it opens the path in
 * the machine's own browser, runs the recipe's page script if there is one,
 * waits for the final URL (Playwright's sign-in pattern), and prints cookies.
 * On a timeout it writes the URL, the visible text and a screenshot to
 * `BSF_SIGN_IN_DIR`, which the trial uploads. A recipe's sign-in then shrinks
 * to the few lines that are about that app.
 */

import { waysOf } from "../lib/ways.js";
import { spawnSyncPortable } from "../lib/portable-spawn.js";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { isAbsolute, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { findBrowser } from "./sandbox.js";

/** The parts of a Playwright page the helper uses. */
export interface PageLike {
  goto(url: string, opts?: { timeout?: number }): Promise<unknown>;
  waitForURL(url: string, opts: { timeout: number }): Promise<void>;
  url(): string;
  title(): Promise<string>;
  innerText(selector: string): Promise<string>;
  screenshot(opts: { path: string; fullPage: boolean }): Promise<unknown>;
}

/** A cookie as a browser context reports it. */
export interface BrowserCookie {
  readonly name: string;
  readonly value: string;
  readonly path?: string;
  readonly httpOnly?: boolean;
  readonly secure?: boolean;
  readonly sameSite?: "Strict" | "Lax" | "None";
  readonly expires?: number;
}

/** A started browser with one page. */
export interface BrowserHandle {
  readonly page: PageLike;
  cookies(): Promise<BrowserCookie[]>;
  close(): Promise<void>;
}

/** Starts a browser; a test passes a fake. */
export type BrowserLauncher = () => Promise<BrowserHandle>;

/**
 * What a session run produced.
 *
 * ok: whether the wait URL was reached.
 * cookies: the cookies, in the sign-in format, when it was.
 * detail: what happened, in one line.
 */
export interface SessionResult {
  readonly ok: boolean;
  readonly cookies: readonly BrowserCookie[];
  readonly detail: string;
}

/**
 * Open a path, run the page script, wait for the URL, and return the cookies.
 *
 * opts.base: the app's address; the path is resolved against it.
 * opts.open: the path to open.
 * opts.waitUrl: a glob for the URL that means signed in.
 * opts.script: a module whose default export receives `{ page, baseUrl, env }`.
 * opts.timeoutSeconds: how long to wait for the URL.
 * opts.dir: where evidence goes on a timeout.
 * launch: starts the browser.
 */
export async function runBrowserSession(
  opts: {
    readonly base: string;
    readonly open: string;
    readonly waitUrl: string;
    readonly script?: string;
    readonly timeoutSeconds: number;
    readonly dir: string;
  },
  launch: BrowserLauncher,
): Promise<SessionResult> {
  const browser = await launch();
  try {
    const target = new URL(opts.open, opts.base).toString();
    await browser.page.goto(target, { timeout: opts.timeoutSeconds * 1000 });
    if (opts.script !== undefined) {
      const path = isAbsolute(opts.script) ? opts.script : resolve(opts.script);
      const mod = (await import(pathToFileURL(path).href)) as { default?: (ctx: unknown) => Promise<void> | void };
      if (typeof mod.default !== "function") throw new Error(`${opts.script} has no default export to run on the page`);
      await mod.default({ page: browser.page, baseUrl: opts.base, env: process.env });
    }
    try {
      await browser.page.waitForURL(opts.waitUrl, { timeout: opts.timeoutSeconds * 1000 });
    } catch {
      const evidence = await writeEvidence(browser.page, opts.dir);
      return { ok: false, cookies: [], detail: `the page never reached ${opts.waitUrl}; it stopped at ${evidence.url} (${evidence.title || "no title"}). Its text and a screenshot are in ${opts.dir}` };
    }
    const cookies = (await browser.cookies()).map((c) => ({
      name: c.name,
      value: c.value,
      ...(c.path === undefined ? {} : { path: c.path }),
      ...(c.httpOnly === undefined ? {} : { httpOnly: c.httpOnly }),
      ...(c.secure === undefined ? {} : { secure: c.secure }),
      ...(c.sameSite === undefined ? {} : { sameSite: c.sameSite }),
      ...(c.expires === undefined ? {} : { expires: c.expires }),
    }));
    if (cookies.length === 0) return { ok: false, cookies: [], detail: `reached ${browser.page.url()} but the browser holds no cookies` };
    return { ok: true, cookies, detail: `reached ${browser.page.url()} with ${cookies.length} cookie(s)` };
  } finally {
    await browser.close().catch(() => undefined);
  }
}

/**
 * Write what the page shows to the evidence folder: its URL, title, visible text and a screenshot.
 *
 * page: the page that did not reach the URL.
 * dir: the folder.
 */
async function writeEvidence(page: PageLike, dir: string): Promise<{ url: string; title: string }> {
  mkdirSync(dir, { recursive: true });
  const url = page.url();
  const title = await page.title().catch(() => "");
  const text = await page.innerText("body").catch(() => "");
  await page.screenshot({ path: join(dir, "stuck.png"), fullPage: true }).catch(() => undefined);
  writeFileSync(join(dir, "stuck.json"), `${JSON.stringify({ url, title, text: text.replace(/\s+/g, " ").trim().slice(0, 2000) }, null, 2)}\n`);
  return { url, title };
}

/** Where `playwright-core` is installed once per machine for this helper. */
export function playwrightHome(): string {
  return join(homedir(), ".cache", "bsf", "playwright-core");
}

/**
 * Start the machine's own browser through `playwright-core`, installing the library once if needed.
 *
 * Uses an installed Chrome or Edge by channel. With none, Playwright's own
 * Chromium is downloaded, as the screenshot does.
 */
export const launchInstalledBrowser: BrowserLauncher = async () => {
  const home = playwrightHome();
  const entry = join(home, "node_modules", "playwright-core", "index.mjs");
  if (!existsSync(entry)) {
    mkdirSync(home, { recursive: true });
    const r = spawnSyncPortable("npm", ["install", "--prefix", home, "--no-audit", "--no-fund", "playwright-core@1"], { stdio: "inherit" });
    if (r.status !== 0 || !existsSync(entry)) throw new Error("could not install playwright-core for the sign-in browser");
  }
  const pw = (await import(pathToFileURL(entry).href)) as {
    chromium: { launch(o: { channel?: string; headless: boolean }): Promise<{ newContext(): Promise<{ newPage(): Promise<PageLike>; cookies(): Promise<BrowserCookie[]> }>; close(): Promise<void> }> };
  };
  const found = findBrowser();
  if (found === null) {
    const r = spawnSyncPortable("npx", ["-y", "playwright@1", "install", "chromium"], { stdio: "inherit" });
    if (r.status !== 0) throw new Error("no browser on this machine, and Chromium could not be downloaded");
  }
  const browser = await pw.chromium.launch({ headless: true, ...(found === null ? {} : { channel: found.channel }) });
  const context = await browser.newContext();
  const page = await context.newPage();
  return { page, cookies: () => context.cookies(), close: () => browser.close() };
};

/**
 * `bsf sandbox browser session --open PATH --wait-url GLOB [--script FILE] [--timeout S] [--base URL]`.
 *
 * sub: must be `session`.
 * args: the flags.
 * write: where output lines go; the cookie JSON goes to stdout.
 * launch: test seam for the browser.
 * Returns 0 with cookies printed, 1 when the URL was not reached, 2 on a wrong command line.
 */
export async function browserCommand(
  sub: string | undefined,
  args: Record<string, string | boolean>,
  write: (line: string, err: boolean) => void,
  launch: BrowserLauncher = launchInstalledBrowser,
): Promise<number> {
  const open = typeof args["open"] === "string" ? args["open"] : "";
  const waitUrl = typeof args["wait-url"] === "string" ? args["wait-url"] : "";
  if (sub !== "session" || open === "" || waitUrl === "") {
    write("usage: bsf sandbox browser session --open PATH --wait-url GLOB [--script FILE] [--timeout SECONDS] [--base URL]", true);
    return 2;
  }
  let base = typeof args["base"] === "string" ? args["base"] : (process.env["BSF_APP_URL"] ?? "");
  if (base === "") {
    try {
      const m = JSON.parse(readFileSync(".factory/sandbox/manifest.json", "utf8")) as Parameters<typeof waysOf>[0];
      base = m.app_url ?? waysOf(m).find((w) => w.address !== null)?.address ?? "";
    } catch {
      /* no manifest here */
    }
  }
  if (base === "") {
    write("no --base, and no web address in .factory/sandbox/manifest.json to open the path against", true);
    return 2;
  }
  const timeout = Number(args["timeout"] ?? 60);
  const dir = process.env["BSF_SIGN_IN_DIR"] ?? mkdtempSync(join(tmpdir(), "bsf-sign-in-"));
  const r = await runBrowserSession(
    {
      base,
      open,
      waitUrl,
      ...(typeof args["script"] === "string" ? { script: args["script"] } : {}),
      timeoutSeconds: Number.isFinite(timeout) && timeout > 0 ? timeout : 60,
      dir,
    },
    launch,
  );
  write(r.detail, true);
  if (!r.ok) return 1;
  write(JSON.stringify({ cookies: r.cookies }), false);
  return 0;
}
