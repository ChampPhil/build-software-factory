/**
 * A failed sign-in arrives with what the runner saw when it looked, and the
 * screenshot uses a browser already on the machine.
 *
 * Two boots of the product repo's setup went to a sign-in that timed out with
 * nothing but the script's last lines. The page it was stuck on (a sign-up
 * form shown to a signed-out browser) was found only after a third boot.
 *
 * Exports:
 *     None. Vitest tests.
 */

import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { lookAtPages, mintSession, visibleText } from "../src/commands/sandbox-proof.js";
import { findBrowser, screenshotPlan, trialSandbox } from "../src/commands/sandbox.js";
import { browserCommand, runBrowserSession, type BrowserHandle, type PageLike } from "../src/commands/browser-session.js";
import type { SandboxManifest } from "../src/commands/sandbox.js";

/** A fetcher that answers from a table of URL to response, following nothing itself. */
function table(routes: Record<string, { status: number; location?: string; body?: string }>) {
  return async (url: string) => {
    const r = routes[url];
    if (r === undefined) throw new Error(`connect ECONNREFUSED ${url}`);
    return { status: r.status, location: r.location ?? null, text: async () => r.body ?? "" };
  };
}

describe("looking at the pages after a failed sign-in", () => {
  it("records status, final URL, title and visible text for the app and each probe path", async () => {
    const dir = mkdtempSync(join(tmpdir(), "bsf-look-"));
    const looks = await lookAtPages({
      appUrl: "http://127.0.0.1:3000/",
      paths: ["/", "/home"],
      cookies: [{ name: "__session", value: "x" }],
      dir,
      screenshot: (_url, file) => { writeFileSync(file, "png"); return true; },
      fetcher: table({
        "http://127.0.0.1:3000/": { status: 200, body: "<html><title>Welcome</title><script>x()</script><h1>Create your account</h1></html>" },
        "http://127.0.0.1:3000/home": { status: 307, location: "/account?ticket=abc" },
        "http://127.0.0.1:3000/account?ticket=abc": { status: 200, body: "<title>Sign up</title><form>Email</form>" },
      }),
    });
    expect(looks[0]).toMatchObject({ status: 200, title: "Welcome", text: "Welcome Create your account" });
    expect(looks[1]).toMatchObject({ status: 200, final_url: "http://127.0.0.1:3000/account?ticket=abc", title: "Sign up" });
    expect(looks.every((l) => l.screenshot !== null && existsSync(l.screenshot))).toBe(true);
    // The cookies the sign-in printed are what the browser loaded.
    expect(JSON.parse(readFileSync(join(dir, "printed-session.json"), "utf8")).cookies[0].name).toBe("__session");
    expect(existsSync(join(dir, "diagnosis.json"))).toBe(true);
  });

  it("strips scripts and tags from visible text", () => {
    expect(visibleText("<style>a{}</style><p>Hi &amp; bye</p><script>alert(1)</script>")).toBe("Hi & bye");
  });

  it("keeps the cookies a sign-in printed before it failed", () => {
    const m = { sign_in: { command: "x", why: "w" } } as unknown as SandboxManifest;
    const minted = mintSession(m, ".", {}, () => ({ status: 1, stdout: '{"cookies":[{"name":"a","value":"b"}]}', stderr: "timed out" }));
    expect(minted.ok).toBe(false);
    expect(minted.ok === false && minted.printed?.[0]?.name).toBe("a");
  });

  it("puts sign_in.diagnosis in trial.json when the sign-in command fails", async () => {
    const port = 44951;
    const dir = mkdtempSync(join(tmpdir(), "bsf-signin-"));
    writeFileSync(join(dir, "candidate.json"), JSON.stringify({
      schema: "sandbox/1", tier: "renders", tier_reason: null,
      commands: { install: "true", build: null, run: `node -e "require('http').createServer((q,r)=>r.end('<title>App</title>Sign up here')).listen(${port},'127.0.0.1')"`, test: null },
      app_url: `http://127.0.0.1:${port}/`, env: [], services: [], egress: [], stubs: [], dropped: [],
      sign_in: { command: "echo waiting for /home; exit 1", why: "w" },
      dependencies: [{ name: "dashboard", kind: "sign_in", stand_in: "session", probe: { path: "/home", signed_in: true }, why: "w" }],
      capabilities: { exercised: ["x"], not_exercised: [] },
      episode: [{ attempt: 1, tried: "t", observed: "o", changed: null }],
      frozen_at: "2026-12-01T00:00:00Z",
    }));
    const t = await trialSandbox({
      manifestPath: join(dir, "candidate.json"), workspace: dir, out: join(dir, "out", "trial.json"),
      appWaitMs: 8000, screenshot: () => false, log: () => {},
    }).catch(async (e) => { throw e; });
    expect(t.sign_in?.ok).toBe(false);
    expect(t.sign_in?.diagnosis?.map((d) => d.url)).toEqual([`http://127.0.0.1:${port}/`, `http://127.0.0.1:${port}/home`]);
    expect(t.sign_in?.diagnosis?.[0]).toMatchObject({ status: 200, title: "App" });
  });
});

describe("the screenshot uses the browser already on the machine", () => {
  it("passes --channel chrome and downloads nothing when Chrome is installed", () => {
    const chrome = findBrowser((p) => p === "/opt/google/chrome/chrome");
    expect(chrome?.channel).toBe("chrome");
    const plan = screenshotPlan(chrome, false, "http://x/", "/tmp/s.png", null);
    expect(plan.install).toBe(false);
    expect(plan.args).toEqual(expect.arrayContaining(["--channel", "chrome"]));
  });

  it("falls back to the download when no browser is found, and still takes the screenshot", () => {
    const none = findBrowser(() => false);
    expect(none).toBeNull();
    const plan = screenshotPlan(none, false, "http://x/", "/tmp/s.png", "/tmp/state.json");
    expect(plan.install).toBe(true);
    expect(plan.args).not.toContain("--channel");
    expect(plan.args).toEqual(expect.arrayContaining(["screenshot", "--load-storage", "/tmp/state.json", "http://x/", "/tmp/s.png"]));
  });
});

/**
 * A fake browser whose page reaches `reaches` after `goto`, or stays where it was opened.
 *
 * reaches: the URL the page ends on.
 */
function fakeBrowser(reaches: string | null): () => Promise<BrowserHandle> {
  return async () => {
    let at = "";
    const page: PageLike = {
      goto: async (url) => { at = reaches ?? url; },
      waitForURL: async (glob) => {
        const re = new RegExp(`^${glob.replace(/[.+?^${}()|[\]\\]/g, "\\$&").replace(/\*\*/g, ".*").replace(/(?<!\.)\*/g, "[^/]*")}$`);
        if (!re.test(at)) throw new Error("timeout");
      },
      url: () => at,
      title: async () => "Create your account",
      innerText: async () => "Sign up with email",
      screenshot: async ({ path }) => { writeFileSync(path, "png"); },
    };
    return { page, cookies: async () => [{ name: "__session", value: "v", path: "/" }], close: async () => {} };
  };
}

describe("bsf sandbox browser session", () => {
  it("prints cookies in the sign-in format once the URL is reached", async () => {
    const lines: string[] = [];
    const code = await browserCommand("session", { open: "/dev-sign-in", "wait-url": "**/home", base: "http://127.0.0.1:3000" }, (l, err) => { if (!err) lines.push(l); }, fakeBrowser("http://127.0.0.1:3000/home"));
    expect(code).toBe(0);
    expect(JSON.parse(lines[0] ?? "{}").cookies[0]).toMatchObject({ name: "__session", value: "v" });
  });

  it("on a timeout writes the URL, the visible text and a screenshot to the evidence folder", async () => {
    const dir = mkdtempSync(join(tmpdir(), "bsf-stuck-"));
    const r = await runBrowserSession({ base: "http://127.0.0.1:3000", open: "/dev-sign-in", waitUrl: "**/home", timeoutSeconds: 1, dir }, fakeBrowser("http://127.0.0.1:3000/account?__ticket=x"));
    expect(r.ok).toBe(false);
    expect(r.detail).toContain("/account");
    const stuck = JSON.parse(readFileSync(join(dir, "stuck.json"), "utf8"));
    expect(stuck).toMatchObject({ url: "http://127.0.0.1:3000/account?__ticket=x", title: "Create your account", text: "Sign up with email" });
    expect(existsSync(join(dir, "stuck.png"))).toBe(true);
  });
});
