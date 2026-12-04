/**
 * Screenshots and a short recording of the live feed, against the demo.
 *
 *   npm run build && node e2e/live-shots.mjs <out dir>
 *
 * The demo's running builder publishes a new line every six seconds, so the
 * recording shows the feed as a person watching it would see it.
 */
import { createRequire } from "node:module";
import { createServer } from "node:http";
import { existsSync } from "node:fs";
import { mkdir, readFile, readdir, rename } from "node:fs/promises";
import { dirname, extname, join } from "node:path";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
const { chromium } = require(process.env.PLAYWRIGHT_PATH ?? "playwright");
const OUT = join(dirname(fileURLToPath(import.meta.url)), "..", "out");
const dest = process.argv[2];
if (dest === undefined) throw new Error("usage: node e2e/live-shots.mjs <out dir>");
const TYPES = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".json": "application/json", ".svg": "image/svg+xml", ".woff2": "font/woff2" };

const server = createServer(async (req, res) => {
  const path = decodeURIComponent(new URL(req.url, "http://x").pathname);
  let file = join(OUT, path);
  if (path.endsWith("/")) file = join(file, "index.html");
  else if (!extname(file) && existsSync(join(file, "index.html"))) file = join(file, "index.html");
  if (!existsSync(file)) { res.writeHead(404); res.end(); return; }
  res.writeHead(200, { "content-type": TYPES[extname(file)] ?? "application/octet-stream" });
  res.end(await readFile(file));
});
await new Promise((r) => server.listen(0, r));
const base = `http://127.0.0.1:${server.address().port}`;
await mkdir(dest, { recursive: true });
const browser = await chromium.launch();

async function demo(page) {
  await page.goto(`${base}/`);
  await page.getByRole("button", { name: /demo/ }).click();
  await page.getByText(/This is a demo/).waitFor();
}

for (const scheme of ["light", "dark"]) {
  for (const [label, viewport] of [["desktop", { width: 1360, height: 900 }], ["mobile", { width: 390, height: 844 }]]) {
    const context = await browser.newContext({ viewport, colorScheme: scheme, deviceScaleFactor: 2 });
    const page = await context.newPage();
    await demo(page);
    await page.locator(".live-feed .feed li").first().waitFor();
    await page.waitForTimeout(13_000);
    await page.locator(".wi-card").first().screenshot({ path: join(dest, `live-briefing-card-${scheme}-${label}.png`) });
    await page.screenshot({ path: join(dest, `live-briefing-${scheme}-${label}.png`), fullPage: true });
    await page.goto(`${base}/request/?id=wi-0145`);
    await page.locator(".live-run .live-feed .feed li").first().waitFor();
    await page.waitForTimeout(7_000);
    await page.locator(".live-run").first().screenshot({ path: join(dest, `live-request-panel-${scheme}-${label}.png`) });
    await context.close();
  }
}

// The recording: the request page's live panel, for about forty seconds.
const vidDir = join(dest, "raw-video");
const context = await browser.newContext({ viewport: { width: 1100, height: 820 }, recordVideo: { dir: vidDir, size: { width: 1100, height: 820 } } });
const page = await context.newPage();
await demo(page);
await page.goto(`${base}/request/?id=wi-0145`);
const panel = page.locator(".live-run").first();
await panel.locator(".feed li").first().waitFor();
await panel.scrollIntoViewIfNeeded();
await page.waitForTimeout(40_000);
await context.close();
const [webm] = (await readdir(vidDir)).filter((f) => f.endsWith(".webm"));
await rename(join(vidDir, webm), join(dest, "live-feed-moving.webm"));
await browser.close();
server.close();
console.log(`saved to ${dest}`);
