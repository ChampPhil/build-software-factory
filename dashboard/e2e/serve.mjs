/** A static file server for the built dashboard that behaves like Cloudflare Pages. Shared by the browser checks. */
import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { existsSync, readFileSync } from "node:fs";
import { join, extname, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
export const OUT = join(here, "..", "out");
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
export function serve() {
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

