/**
 * The phone-layout check: every page, on three phone widths, in light and dark, filled with
 * deliberately awkward made-up content (dashboard/lib/demo-hostile.ts: 300-character words,
 * a shell command as a reason, a path forty folders deep, a long list of rows).
 *
 *   npm -w @bsf/dashboard run build && node dashboard/e2e/phone-layout.mjs [--shots dir] [--widths 360,390] [--quick]
 *
 * It fails when a page:
 *   - scrolls sideways;
 *   - has something wider than the screen that is not meant to scroll on its own;
 *   - cuts text off with no way to read it (hidden overflow with no wrap, or a "..." with no title);
 *   - holds a box taller than one and a half screens with only a few words in it;
 *   - squeezes a line of words into a column narrower than 8rem.
 *
 * Why it exists: a page looked fine on the sample data and broke on the first real long title.
 * One rule for table-like rows is easy to get wrong in one place, so every page is looked at.
 */
import { mkdir } from "node:fs/promises";
import { createRequire } from "node:module";
import { join } from "node:path";
import { serve } from "./serve.mjs";

const require = createRequire(import.meta.url);
const { chromium } = require(process.env.PLAYWRIGHT_PATH ?? "playwright");

const arg = (name) => (process.argv.includes(name) ? process.argv[process.argv.indexOf(name) + 1] : null);
const shotsDir = arg("--shots");
const WIDTHS = (arg("--widths") ?? "360,390,412").split(",").map(Number);
const quick = process.argv.includes("--quick");
const onlyRoutes = arg("--routes")?.split(",") ?? null;
const onlySchemes = (arg("--schemes") ?? "light,dark").split(",");
const HEIGHT = { 360: 740, 390: 844, 412: 915 };

const HOSTILE = "demo/hostile";
const PLAIN = "demo/storefront";
const ROUTES = [
  "/", "/chat/", "/requests/",
  "/request/?id=wi-0143&tab=talk", "/request/?id=wi-0143&tab=runs", "/request/?id=wi-0143&tab=activity",
  "/request/?id=wi-0146&tab=talk", "/request/?id=wi-0146&tab=pr", "/request/?id=wi-0146&tab=runs", "/request/?id=wi-0146&tab=activity",
  "/request/?id=wi-0145", "/request/?id=wi-0147", "/request/?id=wi-0150&tab=pr", "/request/?id=wi-0152&tab=pr",
  "/runs/", "/runs/?id=run-0031", "/runs/?id=run-0028", "/runs/?id=run-0030", "/runs/?id=run-0100",
  "/guardrails/", "/spend/", "/factory/", "/env/",
];

/** Runs in the page: every way a phone layout can fail. */
function inspect({ vw, vh }) {
  const problems = [];
  const name = (el) => {
    const cls = typeof el.className === "string" ? el.className.trim().split(/\s+/).filter(Boolean).slice(0, 2).join(".") : "";
    const text = (el.textContent ?? "").trim().replace(/\s+/g, " ").slice(0, 40);
    return `${el.tagName.toLowerCase()}${cls ? "." + cls : ""} "${text}"`;
  };
  const visible = (el, cs) => cs.display !== "none" && cs.visibility !== "hidden" && Number(cs.opacity) !== 0;
  const scroller = (el) => {
    for (let p = el.parentElement; p !== null && p !== document.body; p = p.parentElement) {
      const o = getComputedStyle(p).overflowX;
      if (o === "auto" || o === "scroll") return true;
    }
    return false;
  };
  const clippedByAncestor = (el) => {
    for (let p = el.parentElement; p !== null && p !== document.body; p = p.parentElement) {
      const o = getComputedStyle(p).overflowX;
      if (o === "hidden" || o === "clip") {
        const r = p.getBoundingClientRect();
        if (r.right <= vw + 1 && r.left >= -1) return true;
      }
    }
    return false;
  };

  // A drawer that is shut keeps its contents but has no width to show them in.
  const shut = (el) => {
    for (let p = el.parentElement; p !== null && p !== document.body; p = p.parentElement) {
      const cs = getComputedStyle(p);
      if ((cs.overflowX === "hidden" || cs.overflowX === "clip") && p.getBoundingClientRect().width < 40) return true;
    }
    return false;
  };
  const root = document.documentElement;
  if (root.scrollWidth > vw + 1) problems.push(`the page scrolls sideways (${root.scrollWidth}px wide on a ${vw}px screen)`);

  for (const el of document.querySelectorAll("body *")) {
    const cs = getComputedStyle(el);
    if (!visible(el, cs)) continue;
    const r = el.getBoundingClientRect();
    if (r.width === 0 && r.height === 0) continue;
    if (el.closest("svg") !== null && el.tagName.toLowerCase() !== "svg") continue;
    if (shut(el)) continue;
    if (r.width <= 1 && r.height <= 1) continue; // visually hidden text, read only by a screen reader
    const fixedOffscreen = cs.position === "fixed" && (r.right <= 0 || r.left >= vw);

    // 1. Wider than the screen, and not inside something that scrolls on its own.
    if (!fixedOffscreen && (r.right > vw + 1 || r.left < -1) && !scroller(el) && !clippedByAncestor(el) && cs.position !== "fixed") {
      problems.push(`wider than the screen: ${name(el)} (${Math.round(r.left)} to ${Math.round(r.right)} on ${vw})`);
    }

    // 2. Text cut off: hidden overflow with no wrap, or a "..." with no way to read the rest.
    const hides = cs.overflowX === "hidden" || cs.overflowX === "clip";
    if (hides && el.scrollWidth > el.clientWidth + 3 && (el.textContent ?? "").trim() !== "" && el.querySelector("img,video,canvas,svg,iframe") === null) {
      const ellipsis = cs.textOverflow === "ellipsis";
      const readable = el.closest("[title]") !== null && (el.closest("[title]").getAttribute("title") ?? "").length >= Math.min(20, (el.textContent ?? "").trim().length);
      if (!ellipsis) problems.push(`text cut off with no way to read it: ${name(el)}`);
      else if (!readable) problems.push(`text ends in "..." and the rest cannot be read: ${name(el)}`);
    }

    // 2b. Lines cut off at the bottom (a line clamp, or a fixed height) with no way to read the rest.
    if ((cs.overflowY === "hidden" || cs.overflowY === "clip") && el.scrollHeight > el.clientHeight + 3 && el.clientHeight > 0 && (el.textContent ?? "").trim() !== "" && el.closest("[title]") === null && el.querySelector("img,video,canvas,svg,iframe") === null && cs.position !== "fixed" && !/^(html|body)$/i.test(el.tagName)) {
      problems.push(`lines cut off at the bottom with no way to read them: ${name(el)}`);
    }

    // 2c. Words spilling out of their own box, onto whatever is next to or under it.
    if (cs.display !== "inline" && cs.overflowY === "visible" && !/^(button|input|select|textarea|svg|img|video|details|summary)$/i.test(el.tagName)) {
      const own = [...el.childNodes].filter((n) => n.nodeType === 3 && (n.textContent ?? "").trim() !== "");
      if (own.length > 0) {
        const range = document.createRange();
        range.setStartBefore(own[0]);
        range.setEndAfter(own[own.length - 1]);
        const t = range.getBoundingClientRect();
        // Tight line spacing lets a big letter poke out a little; a real spill is a whole line or more.
        const slack = Math.max(4, parseFloat(cs.fontSize) * 0.6);
        if (t.bottom > r.bottom + slack || (t.right > r.right + 4 && !scroller(el) && cs.overflowX === "visible" && cs.whiteSpace !== "pre")) {
          problems.push(`words spill out of their box: ${name(el)}`);
        }
      }
    }

    // 3. A tall box with few words: a column squeezed until its text runs down the page.
    const text = (el.textContent ?? "").trim();
    if (r.height > 1.5 * vh && text.length < 250 && el.matches("body *:not(main):not(.wrap)") && el.querySelector("img,video,canvas,svg,iframe,pre,table") === null && cs.position !== "fixed") {
      if (!["IMG", "VIDEO", "CANVAS", "SVG", "IFRAME", "PRE"].includes(el.tagName.toUpperCase()) && !el.closest("pre")) {
        problems.push(`taller than 1.5 screens with only ${text.length} characters: ${name(el)} (${Math.round(r.height)}px)`);
      }
    }

    // 4. A block of words in a column narrower than 8rem that has wrapped onto many lines.
    if (cs.display !== "inline" && !/^(button|input|select|textarea|option|svg|img)$/i.test(el.tagName)) {
      const own = [...el.childNodes].filter((n) => n.nodeType === 3).map((n) => n.textContent ?? "").join("").trim();
      if (own.length >= 12 && r.width < 128 && cs.whiteSpace !== "nowrap") {
        const line = parseFloat(cs.lineHeight) || parseFloat(cs.fontSize) * 1.3;
        const rows = (r.height - parseFloat(cs.paddingTop) - parseFloat(cs.paddingBottom)) / line;
        if (rows >= 3.5) problems.push(`a column ${Math.round(r.width)}px wide holds words over ${Math.round(rows)} lines: ${name(el)}`);
      }
    }
  }
  return problems;
}

const signedInAs = (repo) => ({ token: "demo-mode-no-token", repo });

async function newPage(browser, base, { width, scheme, repo }) {
  const context = await browser.newContext({
    viewport: { width, height: HEIGHT[width] ?? 800 },
    isMobile: true, hasTouch: true, deviceScaleFactor: 1, colorScheme: scheme,
  });
  if (repo !== null) {
    const s = signedInAs(repo);
    await context.addInitScript(({ token, repo: r, scheme: sc }) => {
      localStorage.setItem("bsf.token", token);
      localStorage.setItem("bsf.repo", r);
      localStorage.setItem("bsf.repos", JSON.stringify([r]));
      localStorage.setItem("bsf.remember", "true");
      localStorage.setItem("bsf.theme", sc);
    }, { ...s, scheme });
  }
  const page = await context.newPage();
  const errors = [];
  page.on("pageerror", (e) => errors.push(String(e)));
  await page.route("**/*", (route) => {
    const url = new URL(route.request().url());
    return url.origin === base ? route.continue() : route.abort();
  });
  return { context, page, errors };
}

const problems = [];
let looked = 0;
const { server, base } = await serve();
const browser = await chromium.launch();
try {
  const plans = [];
  for (const width of WIDTHS) for (const scheme of onlySchemes) {
    plans.push({ width, scheme, repo: HOSTILE, routes: onlyRoutes ?? ROUTES, label: "hostile" });
    if (!quick && onlyRoutes === null) plans.push({ width, scheme, repo: PLAIN, routes: ["/", "/requests/", "/runs/", "/request/?id=wi-0146&tab=pr", "/factory/"], label: "demo" });
    if (onlyRoutes === null) plans.push({ width, scheme, repo: null, routes: ["/", "/?repo=acme%2Fwidgets"], label: "signed out" });
  }
  for (const plan of plans) {
    const { context, page, errors } = await newPage(browser, base, plan);
    for (const route of plan.routes) {
      await page.goto(base + route);
      await page.locator("main, .signin, body").first().waitFor();
      // Let the data arrive and the page settle; the demo answers in the browser, so this is short.
      await page.waitForTimeout(1100);
      const found = await page.evaluate(inspect, { vw: plan.width, vh: HEIGHT[plan.width] ?? 800 });
      looked++;
      const where = `${plan.label} ${route} at ${plan.width}px, ${plan.scheme}`;
      for (const f of [...new Set(found)].slice(0, 6)) problems.push(`${where}: ${f}`);
      if (found.length === 0) console.log("  ok  ", where);
      else console.log("  FAIL", where, `(${found.length})`);
      if (shotsDir !== null) {
        await mkdir(shotsDir, { recursive: true });
        const file = `${plan.label.replace(/ /g, "-")}-${plan.width}-${plan.scheme}-${route === "/" ? "home" : route.replace(/[/?=&%]+/g, "-").replace(/^-|-$/g, "")}.png`;
        await page.screenshot({ path: join(shotsDir, file), fullPage: true });
      }
    }
    for (const e of errors) problems.push(`${plan.label} at ${plan.width}px, ${plan.scheme}: browser error ${e}`);
    await context.close();
  }
} finally {
  await browser.close();
  server.close();
}

console.log(`\nLooked at ${looked} pages.`);
if (problems.length > 0) {
  console.log(`\n${problems.length} problem${problems.length === 1 ? "" : "s"}:`);
  for (const p of problems) console.log("  - " + p);
  process.exit(1);
}
console.log("Every page fits a phone.");
