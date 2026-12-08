import { spawn, execFileSync } from "node:child_process";
import { existsSync, mkdirSync, openSync, readFileSync, writeFileSync } from "node:fs";
import { createConnection } from "node:net";
import { dirname, join } from "node:path";
import { sandboxSettings } from "../lib/settings.js";
import { HOST_APP_PORT } from "./sandbox.js";
import { readPortsRecord } from "../lib/ports.js";

/**
 * `bsf browser serve`: run the browser on the runner, outside the agent's firewall.
 *
 * The browser the roles drive used to run inside the agent's container, so
 * every page load went through the agent's firewall. AWF rejects a match-all
 * domain, so each host an app's pages call (a font, a sign-in widget, an
 * analytics script, a payment iframe) had to be learned one boot at a time,
 * and a service on the runner's loopback was out of the browser's reach
 * altogether. That one placement caused most sandbox amendments.
 *
 * This starts a Playwright server on the runner, from the same Playwright
 * build the agent's `playwright-cli` uses (so the protocol matches), and
 * points the CLI at it with `browser.remoteEndpoint` in
 * `.playwright/cli.config.json`. The agent still types `playwright-cli open`;
 * the page now loads on the runner, with the runner's open network, beside
 * the app. Screenshots, videos and snapshots come back over the connection.
 *
 * `host.docker.internal` is mapped to the runner's loopback, so the same
 * address (`http://host.docker.internal:8787`) reaches the app from the
 * agent's shell and from the browser.
 *
 * The agent's own commands stay behind the firewall, and the browser holds
 * no secret: the app's secrets stay in the app's process. Turned off by
 * factory.yaml `sandbox.open_network: false`, which keeps the browser in the
 * container behind the manifest's egress list.
 *
 * THE APP'S ORIGIN IS A SECURE CONTEXT
 *
 * `http://host.docker.internal` is not one, so the browser hid
 * `navigator.clipboard`, `crypto.subtle`, service workers and `Secure`
 * cookies from the app, and a change that used one could never be verified.
 * Both browsers are told to treat that one origin, and no other, as secure
 * (Chromium's `--unsafely-treat-insecure-origin-as-secure`). Chromium's
 * headless shell ignores the switch, so both run the full `chromium` channel.
 *
 * The browser on the runner gets the switch from the runner itself
 * (`launchServer`). `run-server` drops a client's launch arguments unless
 * started with `--unsafe` (playwright-core, playwrightServer.ts
 * `filterLaunchOptions`), which would let the agent choose the executable the
 * runner starts.
 *
 * Never fatal: when the server fails, the agent's browser runs in its own
 * container, with the same origin treated as secure there.
 */

/** The port the browser server listens on. The host-access roles let the agent reach it. */
export const BROWSER_PORT = 8794;

/** The origin the agent's browser views the app at, when the app runs on the runner. */
export const APP_ORIGIN = `http://host.docker.internal:${HOST_APP_PORT}`;

const SECURE_FLAG = "--unsafely-treat-insecure-origin-as-secure=";

/** The browser channel that honours the secure-origin switch: the full browser, not the headless shell. */
export const BROWSER_CHANNEL = "chromium";

/** The endpoint the agent's CLI connects to. */
export const browserEndpoint = (port: number): string => `ws://host.docker.internal:${port}/?browser=chromium`;

/** The config file's text as an object; empty when there is none or it is not one. */
function parseConfig(current: string | null): Record<string, unknown> {
  let cfg: Record<string, unknown> = {};
  try {
    const parsed = current === null ? {} : (JSON.parse(current) as unknown);
    if (typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)) cfg = parsed as Record<string, unknown>;
  } catch {
    cfg = {};
  }
  return cfg;
}

const objectAt = (from: Record<string, unknown>, key: string): Record<string, unknown> => {
  const v = from[key];
  return typeof v === "object" && v !== null && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
};

/**
 * The CLI config for a browser in the agent's container: the app's origin is
 * treated as secure, keeping everything a repo or an earlier step put there.
 * Chromium keeps only the last of a repeated switch, so origins the config
 * already names are carried in the same one. A config for another browser is
 * left as it is.
 *
 * @param current - the config file's text, or null when there is none
 */
export function withSecureOrigin(current: string | null, origin: string = APP_ORIGIN): string {
  const cfg = parseConfig(current);
  const browser = objectAt(cfg, "browser");
  const name = browser["browserName"];
  if (name !== undefined && name !== "chromium") return `${JSON.stringify(cfg, null, 2)}\n`;
  const launch = objectAt(browser, "launchOptions");
  const args = Array.isArray(launch["args"]) ? (launch["args"] as unknown[]).filter((a): a is string => typeof a === "string") : [];
  const named = args.filter((a) => a.startsWith(SECURE_FLAG)).flatMap((a) => a.slice(SECURE_FLAG.length).split(","));
  const origins = [...new Set([...named, origin].filter(Boolean))];
  const launchOptions = {
    ...launch,
    channel: launch["channel"] ?? BROWSER_CHANNEL,
    args: [...args.filter((a) => !a.startsWith(SECURE_FLAG)), SECURE_FLAG + origins.join(",")],
  };
  return `${JSON.stringify({ ...cfg, browser: { ...browser, launchOptions } }, null, 2)}\n`;
}

/**
 * The CLI config with the remote browser set, keeping everything a repo or an
 * earlier step put there.
 *
 * @param current - the config file's text, or null when there is none
 * @param port - the browser server's port
 */
export function withRemoteBrowser(current: string | null, port: number): string {
  const cfg = parseConfig(current);
  return `${JSON.stringify({ ...cfg, browser: { ...objectAt(cfg, "browser"), remoteEndpoint: browserEndpoint(port) } }, null, 2)}\n`;
}

/**
 * The browser server's launch options. Only the factory's own: nothing from
 * the checkout, which is the change under judgement, reaches a process on the
 * runner.
 *
 * @param port - the port to listen on
 */
export function serverLaunchOptions(port: number, origin: string = APP_ORIGIN): {
  readonly channel: string;
  readonly host: string;
  readonly port: number;
  readonly wsPath: string;
  readonly args: readonly string[];
} {
  return { channel: BROWSER_CHANNEL, host: "0.0.0.0", port, wsPath: "/", args: [SECURE_FLAG + origin] };
}

/**
 * The server program, passed to `node --input-type=module -e`. Arguments:
 * playwright-core's `index.js`, then the launch options as JSON. One browser
 * serves every session, each with its own contexts; one that dies is started
 * again, a few times.
 */
export const BROWSER_SERVER_SOURCE = String.raw`import { createRequire } from "node:module";
const [core, options] = process.argv.slice(1);
const { chromium } = createRequire(core)(core);
let restarts = 0;
const fail = (e) => { console.error(e); process.exit(1); };
const serve = async () => {
  const server = await chromium.launchServer(JSON.parse(options));
  server.on("close", () => {
    if (++restarts > 5) process.exit(1);
    serve().catch(fail);
  });
};
serve().catch(fail);
`;

/**
 * The docker bridge's IPv4 address on the runner, from `ip -4 -o addr show docker0`;
 * Docker's default when it cannot be read.
 */
export function bridgeAddress(read: () => string): string {
  try {
    const m = /\binet\s+(\d{1,3}(?:\.\d{1,3}){3})\//.exec(read());
    if (m?.[1] !== undefined && !m[1].startsWith("127.")) return m[1];
  } catch {
    // no docker0: the default below
  }
  return "172.17.0.1";
}

/** Where the agent's Playwright build lives on the runner: `@playwright/cli`'s own playwright-core. */
export function playwrightCoreCli(globalRoot: string): string | null {
  for (const p of [
    join(globalRoot, "@playwright", "cli", "node_modules", "playwright-core", "cli.js"),
    join(globalRoot, "playwright-core", "cli.js"),
  ]) {
    if (existsSync(p)) return p;
  }
  return null;
}

/** Wait until something listens on the port, or the time is up. */
async function listening(port: number, ms: number): Promise<boolean> {
  const until = Date.now() + ms;
  while (Date.now() < until) {
    const ok = await new Promise<boolean>((done) => {
      const s = createConnection({ host: "127.0.0.1", port }, () => {
        s.end();
        done(true);
      });
      s.on("error", () => done(false));
    });
    if (ok) return true;
    await new Promise((r) => setTimeout(r, 500));
  }
  return false;
}

/** Rewrite the checkout's `.playwright/cli.config.json`, never as part of a commit of a file it created. */
function writeCliConfig(root: string, change: (current: string | null) => string): void {
  const dir = join(root, ".playwright");
  const file = join(dir, "cli.config.json");
  mkdirSync(dir, { recursive: true });
  const had = existsSync(file);
  writeFileSync(file, change(had ? readFileSync(file, "utf8") : null));
  // The builder commits what it changed; a runner-only setting is not one of
  // them. The checkout's own exclude list is never part of a pull request.
  if (!had) {
    try {
      const exclude = join(root, ".git", "info", "exclude");
      const text = existsSync(exclude) ? readFileSync(exclude, "utf8") : "";
      if (!text.split(/\r?\n/).includes("/.playwright/cli.config.json")) {
        mkdirSync(join(root, ".git", "info"), { recursive: true });
        writeFileSync(exclude, `${text}${text === "" || text.endsWith("\n") ? "" : "\n"}/.playwright/cli.config.json\n`);
      }
    } catch {
      // Not a git checkout: nothing commits from it.
    }
  }
}

export async function browserServe(opts: {
  readonly root: string;
  readonly port?: number;
  /** The sandbox's info file, where the ports chosen for this run are written. */
  readonly infoFile?: string;
  readonly log?: (line: string) => void;
}): Promise<{ readonly served: boolean; readonly why: string }> {
  const log = opts.log ?? ((l: string) => process.stdout.write(`${l}\n`));
  // The ports come from the sandbox's info file: the app may not be on the default one.
  let chosen: ReturnType<typeof readPortsRecord> = null;
  try {
    chosen = readPortsRecord(readFileSync(opts.infoFile ?? "/tmp/gh-aw/agent/bsf/app.json", "utf8"));
  } catch {
    chosen = null;
  }
  const port = opts.port ?? chosen?.browser ?? BROWSER_PORT;
  const origin = chosen?.app == null ? APP_ORIGIN : `http://host.docker.internal:${chosen.app}`;
  let yaml: string | null = null;
  try {
    yaml = readFileSync(join(opts.root, ".factory/definition/factory.yaml"), "utf8");
  } catch {
    yaml = null;
  }
  const done = (served: boolean, why: string) => {
    log(why);
    return { served, why };
  };
  // First, whatever happens next: a browser left in the agent's container
  // needs the app's origin treated as secure too.
  try {
    writeCliConfig(opts.root, (current) => withSecureOrigin(current, origin));
  } catch (e) {
    log(`could not write the browser's settings (${(e as Error).message}); a browser in the container will not treat ${origin} as secure`);
  }
  if (!sandboxSettings(yaml).openNetwork) return done(false, "sandbox.open_network is off: the browser stays in the agent's container, behind the sandbox's egress list");

  let globalRoot: string;
  try {
    globalRoot = execFileSync("npm", ["root", "-g"], { encoding: "utf8" }).trim();
  } catch (e) {
    return done(false, `could not find npm's global folder (${(e as Error).message}); the browser stays in the agent's container`);
  }
  const cli = playwrightCoreCli(globalRoot);
  if (cli === null) return done(false, "the Playwright CLI is not installed on the runner; the browser stays in the agent's container");

  const temp = process.env["RUNNER_TEMP"] ?? "/tmp";
  const env = { ...process.env, PLAYWRIGHT_BROWSERS_PATH: process.env["PLAYWRIGHT_BROWSERS_PATH"] ?? join(temp, "gh-aw", "playwright-browsers") };
  // A no-op when gh-aw already installed this build's browser.
  try {
    execFileSync(process.execPath, [cli, "install", "chromium"], { env, stdio: "ignore", timeout: 300_000 });
  } catch {
    // Starting the server below says whether a browser is there.
  }

  // The same address reaches the app from the agent's shell and from here.
  // It must be the docker bridge's address, never 127.0.0.1: the agent's
  // container is given the runner's hosts file, and there 127.0.0.1 is the
  // container itself, so the app and this server were refused from inside
  // it. The bridge address is the runner from both sides, and the agent's
  // firewall lets it through on the forwarded ports.
  try {
    if (process.platform === "linux" && !/\bhost\.docker\.internal\b/.test(readFileSync("/etc/hosts", "utf8"))) {
      const ip = bridgeAddress(() => execFileSync("ip", ["-4", "-o", "addr", "show", "docker0"], { encoding: "utf8" }));
      execFileSync("sudo", ["sh", "-c", `echo '${ip} host.docker.internal' >> /etc/hosts`], { stdio: "ignore" });
    }
  } catch {
    log("could not map host.docker.internal on the runner; pages that name it may not load");
  }

  const out = openSync(join(temp, "bsf-browser-server.log"), "a");
  const core = join(dirname(cli), "index.js");
  const child = spawn(process.execPath, ["--input-type=module", "-e", BROWSER_SERVER_SOURCE, core, JSON.stringify(serverLaunchOptions(port, origin))], {
    env,
    detached: true,
    stdio: ["ignore", out, out],
  });
  child.unref();
  if (!(await listening(port, 30_000))) {
    return done(false, `the browser server did not start on port ${port} (see ${join(temp, "bsf-browser-server.log")}); the browser stays in the agent's container`);
  }

  writeCliConfig(opts.root, (current) => withRemoteBrowser(current, port));
  return done(true, `the browser runs on the runner with an open network; the agent's playwright-cli connects to ${browserEndpoint(port)}`);
}
