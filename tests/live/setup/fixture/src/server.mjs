/**
 * server.mjs — the status page.
 *
 * Purpose:
 *     One HTTP server. The heading is Status. The body includes the public
 *     key the client reads, so a boot that sets NEXT_PUBLIC_SOME_KEY can
 *     show it. Build copies this file to dist/server.mjs; start runs the copy.
 *
 * Key terms:
 *     - PORT: the listen port. 3000 when unset.
 *
 * Exports:
 *     None. Running the file listens until the process is killed.
 */

import http from "node:http";

const port = Number(process.env.PORT ?? 3000);
const shown = process.env.NEXT_PUBLIC_SOME_KEY ?? "missing";

http
  .createServer((req, res) => {
    res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
    res.end(`<h1>Status</h1><p>${shown}</p>`);
  })
  .listen(port, "127.0.0.1");
