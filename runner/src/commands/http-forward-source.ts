/**
 * The program between the agent's browser and the app: it passes every
 * request and response through unchanged and writes one line per response to
 * a request log on the runner, outside the agent's container.
 *
 * WHY THIS EXISTS
 *
 * The walkthrough gate used to read lists the agent typed by hand. The
 * passing boot's report named five failed requests while the app had
 * answered many more with errors, and two boots failed on how the agent
 * worded handled 401s. The factory already owns the process between the
 * browser and the app; recording there means the gate reads what happened.
 *
 * Bodies are piped, never buffered, so chunked responses and server-sent
 * events arrive as they are written. A WebSocket upgrade becomes a raw
 * two-way pipe after the handshake is forwarded. Query values are removed
 * from the logged path: they can carry tokens.
 *
 * Arguments: listen port, target port, request log path, mirror path ("" for
 * none), then the process mark last. It is passed to `node --input-type=module -e`.
 */
export const HTTP_FORWARD_SOURCE = String.raw`import http from "node:http";
import net from "node:net";
import { appendFileSync, copyFileSync, existsSync } from "node:fs";
const [listen, to, logFile, mirror] = process.argv.slice(1);
const target = Number(to);
const strip = (p) => {
  const q = p.indexOf("?");
  if (q < 0) return p;
  const names = p.slice(q + 1).split("&").filter(Boolean).map((kv) => kv.split("=")[0] + "=");
  return p.slice(0, q) + "?" + names.join("&");
};
const record = (entry) => {
  try { appendFileSync(logFile, JSON.stringify(entry) + "\n"); } catch {}
};
const server = http.createServer((req, res) => {
  const t = new Date().toISOString();
  const dest = req.headers["sec-fetch-dest"] ?? null;
  const up = http.request({ host: "127.0.0.1", port: target, method: req.method, path: req.url, headers: req.rawHeaders, setHost: false }, (r) => {
    let bytes = 0;
    r.on("data", (c) => { bytes += c.length; });
    r.on("end", () => record({ t, method: req.method, path: strip(req.url ?? "/"), status: r.statusCode, dest, bytes }));
    res.writeHead(r.statusCode ?? 502, r.statusMessage, r.rawHeaders);
    res.flushHeaders();
    r.pipe(res);
  });
  up.on("error", (e) => {
    record({ t, method: req.method, path: strip(req.url ?? "/"), status: 502, dest, bytes: 0, error: e.message });
    if (!res.headersSent) res.writeHead(502);
    res.end();
  });
  req.pipe(up);
});
server.on("upgrade", (req, socket, head) => {
  const t = new Date().toISOString();
  const u = net.connect(target, "127.0.0.1", () => {
    const lines = [req.method + " " + req.url + " HTTP/" + req.httpVersion];
    for (let i = 0; i < req.rawHeaders.length; i += 2) lines.push(req.rawHeaders[i] + ": " + req.rawHeaders[i + 1]);
    u.write(lines.join("\r\n") + "\r\n\r\n");
    if (head && head.length > 0) u.write(head);
    u.pipe(socket).pipe(u);
    record({ t, method: req.method, path: strip(req.url ?? "/"), status: 101, dest: req.headers["sec-fetch-dest"] ?? null, bytes: 0 });
  });
  u.on("error", () => socket.destroy());
  socket.on("error", () => u.destroy());
});
server.keepAliveTimeout = 65000;
server.listen(Number(listen), "0.0.0.0");
if (mirror) setInterval(() => { try { if (existsSync(logFile)) copyFileSync(logFile, mirror); } catch {} }, 3000).unref();
`;
