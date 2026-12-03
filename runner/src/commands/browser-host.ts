import { spawn, execFileSync } from "node:child_process";
import { existsSync, mkdirSync, openSync, readFileSync, writeFileSync } from "node:fs";
import { createConnection } from "node:net";
import { join } from "node:path";
import { sandboxSettings } from "../lib/settings.js";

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
 * Never fatal: when anything here fails the config is left alone and the
 * agent's browser runs where it always did.
 */

/** The port the browser server listens on. The host-access roles let the agent reach it. */
export const BROWSER_PORT = 8794;

/** The endpoint the agent's CLI connects to. */
export const browserEndpoint = (port: number): string => `ws://host.docker.internal:${port}/?browser=chromium`;

/**
 * The CLI config with the remote browser set, keeping everything a repo or an
 * earlier step put there.
 *
 * @param current - the config file's text, or null when there is none
 * @param port - the browser server's port
 */
export function withRemoteBrowser(current: string | null, port: number): string {
  let cfg: Record<string, unknown> = {};
  try {
    const parsed = current === null ? {} : (JSON.parse(current) as unknown);
    if (typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)) cfg = parsed as Record<string, unknown>;
  } catch {
    cfg = {};
  }
  const browser = typeof cfg["browser"] === "object" && cfg["browser"] !== null ? (cfg["browser"] as Record<string, unknown>) : {};
  return `${JSON.stringify({ ...cfg, browser: { ...browser, remoteEndpoint: browserEndpoint(port) } }, null, 2)}\n`;
}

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

export async function browserServe(opts: {
  readonly root: string;
  readonly port?: number;
  readonly log?: (line: string) => void;
}): Promise<{ readonly served: boolean; readonly why: string }> {
  const log = opts.log ?? ((l: string) => process.stdout.write(`${l}\n`));
  const port = opts.port ?? BROWSER_PORT;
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
  const child = spawn(process.execPath, [cli, "run-server", "--port", String(port), "--host", "0.0.0.0"], {
    env,
    detached: true,
    stdio: ["ignore", out, out],
  });
  child.unref();
  if (!(await listening(port, 30_000))) {
    return done(false, `the browser server did not start on port ${port} (see ${join(temp, "bsf-browser-server.log")}); the browser stays in the agent's container`);
  }

  const dir = join(opts.root, ".playwright");
  const file = join(dir, "cli.config.json");
  mkdirSync(dir, { recursive: true });
  const had = existsSync(file);
  writeFileSync(file, withRemoteBrowser(had ? readFileSync(file, "utf8") : null, port));
  // The builder commits what it changed; a runner-only setting is not one of
  // them. The checkout's own exclude list is never part of a pull request.
  if (!had) {
    try {
      const exclude = join(opts.root, ".git", "info", "exclude");
      const text = existsSync(exclude) ? readFileSync(exclude, "utf8") : "";
      if (!text.split(/\r?\n/).includes("/.playwright/cli.config.json")) {
        mkdirSync(join(opts.root, ".git", "info"), { recursive: true });
        writeFileSync(exclude, `${text}${text === "" || text.endsWith("\n") ? "" : "\n"}/.playwright/cli.config.json\n`);
      }
    } catch {
      // Not a git checkout: nothing commits from it.
    }
  }
  return done(true, `the browser runs on the runner with an open network; the agent's playwright-cli connects to ${browserEndpoint(port)}`);
}
