/**
 * port-holds.test.ts — what counts as a service being ready when the recipe gives no ready_command.
 *
 * The corpus's py-api fixture healed a warm trial that needed no healing:
 * the trial called Postgres ready while it was still initialising, because
 * Docker's port proxy accepts a connection with nothing listening behind it.
 * These three local servers stand in for the cases `portHolds` must tell apart.
 */
import { createServer, type Server } from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import { portHolds } from "../src/commands/sandbox.js";

const servers: Server[] = [];
afterEach(() => {
  for (const s of servers.splice(0)) s.close();
});

/**
 * Listen on a free port with the given connection handler.
 *
 * onConnection: what the server does with each client.
 * Returns the port.
 */
async function serve(onConnection: Parameters<typeof createServer>[1]): Promise<number> {
  const server = createServer(onConnection);
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const addr = server.address();
  if (addr === null || typeof addr === "string") throw new Error("no port");
  return addr.port;
}

describe("a published port with something real behind it", () => {
  it("is not ready when the connection is closed at once, as Docker's proxy does with nothing listening", async () => {
    const port = await serve((socket) => socket.destroy());
    expect(await portHolds(port)).toBe(false);
  });

  it("is ready when the server keeps the connection open and waits for the client, as Postgres does", async () => {
    const port = await serve(() => { /* hold it */ });
    expect(await portHolds(port)).toBe(true);
  });

  it("is ready when the server greets first and then closes, as MySQL-style servers do", async () => {
    const port = await serve((socket) => socket.end("hello\n"));
    expect(await portHolds(port)).toBe(true);
  });

  it("is not ready when nothing listens at all", async () => {
    const port = await serve(() => {});
    servers.splice(0).forEach((s) => s.close());
    await new Promise((r) => setTimeout(r, 50));
    expect(await portHolds(port)).toBe(false);
  });
});
