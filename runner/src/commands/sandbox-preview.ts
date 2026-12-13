import { spawn, spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { closeSync, mkdirSync, openSync } from "node:fs";
import { createServer, isIPv4, createConnection, type Socket } from "node:net";
import { join } from "node:path";
import { sandboxExec } from "./sandbox-exec.js";
import { hostAppCommand, httpProbe, shellBase, stopApp, type SandboxManifest } from "./sandbox.js";

export interface PreviewEndpoint {
  readonly host: string;
  readonly port: number;
  readonly stop: () => void;
}

function docker(args: readonly string[]): string | null {
  const result = spawnSync("docker", [...args], { env: shellBase(), encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], timeout: 5000 });
  return result.status === 0 ? result.stdout.trim() : null;
}

function serviceAddresses(env: Readonly<Record<string, string>>, services: SandboxManifest["services"]): Record<string, string> {
  return Object.fromEntries(Object.entries(env).map(([name, value]) => {
    try {
      const url = new URL(value);
      if (!["127.0.0.1", "localhost", "[::1]"].includes(url.hostname)) return [name, value];
      const service = services.find((candidate) => candidate.port === Number(url.port));
      if (service === undefined) return [name, value];
      url.hostname = service.name;
      url.port = String(service.container_port ?? service.port);
      return [name, url.href];
    } catch {
      return [name, value];
    }
  }));
}

/** Use a private bridge so an edited startup command has an app port without external egress. */
export async function bootSandboxPreview(opts: {
  readonly workspace: string;
  readonly env: Readonly<Record<string, string>>;
  readonly services?: SandboxManifest["services"];
  readonly build: string | null;
  readonly run: string;
  readonly port: number;
  readonly probe: URL;
  readonly logDir: string;
  readonly waitMs?: number;
}): Promise<PreviewEndpoint> {
  if (process.platform !== "linux") throw new Error("An edited app needs a Linux sandbox runner.");
  const network = `bsf-app-${randomBytes(12).toString("hex")}`;
  const spec = sandboxExec(opts.workspace, hostAppCommand(opts.build, opts.run), {
    ...serviceAddresses(opts.env, opts.services ?? []), HOST: "0.0.0.0", PORT: String(opts.port),
  });
  mkdirSync(opts.logDir, { recursive: true });
  const out = openSync(join(opts.logDir, "app.log"), "a", 0o600);
  let started = false;
  const connected: string[] = [];
  const stop = () => {
    docker(["rm", "-f", spec.name]);
    for (const service of connected) docker(["network", "disconnect", network, service]);
    docker(["network", "rm", network]);
  };
  try {
    if (docker(["network", "create", "--driver", "bridge", "--internal", network]) === null) {
      throw new Error("The runner could not create a private app network.");
    }
    for (const service of opts.services ?? []) {
      const name = `bsf-${service.name}`;
      const alias = service.name;
      if (!/^[A-Za-z0-9][A-Za-z0-9_.-]*$/.test(alias) || docker(["network", "connect", "--alias", alias, network, name]) === null) {
        throw new Error("The runner could not connect a sandbox service to the private app network.");
      }
      connected.push(name);
    }
    const args = spec.args.map((arg) => arg === "--network=none" ? `--network=${network}` : arg);
    const child = spawn("docker", args, { env: shellBase(), stdio: ["pipe", out, out] });
    let exited = false;
    child.on("exit", () => { exited = true; });
    child.on("error", () => { exited = true; });
    child.stdin?.on("error", () => undefined);
    child.stdin?.end(spec.stdin);
    const probe = new URL(opts.probe);
    probe.port = String(opts.port);
    const deadline = Date.now() + (opts.waitMs ?? 180_000);
    while (!exited && Date.now() < deadline) {
      const host = docker(["inspect", "--format", "{{range .NetworkSettings.Networks}}{{.IPAddress}}{{end}}", spec.name]);
      if (host !== null && isIPv4(host)) {
        probe.hostname = host;
        const answer = await httpProbe(probe.href, Math.min(2000, Math.max(deadline - Date.now(), 1)));
        if (answer.status !== null && answer.status < 500) {
          started = true;
          return { host, port: opts.port, stop };
        }
      }
      await new Promise((resolve) => setTimeout(resolve, 500));
    }
    throw new Error("The edited app did not answer on its private port. Check the app log.");
  } finally {
    closeSync(out);
    if (!started) stop();
  }
}

/** Keep the app URL and the request recorder in place while changing the app behind them. */
export async function bridgeSandboxPreview(
  port: number,
  current: () => PreviewEndpoint | null,
): Promise<() => void> {
  const connections = new Set<Socket>();
  const server = createServer((client) => {
    const target = current();
    if (target === null) return client.destroy();
    const remote = createConnection({ host: target.host, port: target.port });
    connections.add(client);
    client.once("close", () => {
      connections.delete(client);
      remote.destroy();
    });
    client.on("error", () => remote.destroy());
    remote.on("error", () => client.destroy());
    remote.once("close", () => client.destroy());
    client.pipe(remote).pipe(client);
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, "127.0.0.1", () => {
      server.removeListener("error", reject);
      resolve();
    });
  });
  return () => {
    for (const socket of connections) socket.destroy();
    server.close();
  };
}

export function sandboxPreviewControl() {
  let current: PreviewEndpoint | null = null;
  let closeBridge: (() => void) | null = null;
  return {
    get active() { return current !== null; },
    async replace(next: Parameters<typeof bootSandboxPreview>[0], publicPort: number) {
      const candidate = await bootSandboxPreview(next);
      const previous = current;
      current = candidate;
      try {
        if (closeBridge === null) {
          stopApp();
          closeBridge = await bridgeSandboxPreview(publicPort, () => current);
        }
      } catch (error) {
        current = previous;
        candidate.stop();
        throw error;
      }
      previous?.stop();
    },
    close() {
      closeBridge?.();
      closeBridge = null;
      current?.stop();
      current = null;
    },
  };
}
