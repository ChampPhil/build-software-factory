import { describe, it, expect, vi } from "vitest";
import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";

/** Seconds from now the fake hour resets. */
let resetIn = 0;
vi.mock("node:child_process", async (original) => ({
  ...(await original<typeof import("node:child_process")>()),
  spawn: (_file: string, args: string[]) => {
    const child = Object.assign(new EventEmitter(), { stdin: new PassThrough(), stdout: new PassThrough(), stderr: new PassThrough(), kill: () => true });
    const reset = args.includes("rate_limit");
    setImmediate(() => {
      if (reset) child.stdout.write(String(Math.floor(Date.now() / 1000) + resetIn));
      else child.stderr.write("gh: API rate limit exceeded for installation ID 1. (HTTP 403)");
      setImmediate(() => child.emit("close", reset ? 0 : 1));
    });
    return child;
  },
}));

const { GitHub } = await import("../src/lib/github.js");

describe("how long a spent rate limit is waited out", () => {
  const client = (waits: number[]) => new GitHub({ repo: "o/r", rateLimitWaitMs: 600_000, sleep: async (ms) => void waits.push(ms) });

  it("fails at once when the reset is further off than it may wait", async () => {
    resetIn = 1800;
    const waits: number[] = [];
    await expect(client(waits).get("repos/o/r")).rejects.toThrow(/rate limit/);
    expect(waits).toEqual([]);
  });

  it("spends one allowance across all its calls, not one each: settle waited twice and was cancelled", async () => {
    resetIn = 250;
    const waits: number[] = [];
    const gh = client(waits);
    await expect(gh.get("repos/o/r/a")).rejects.toThrow(/rate limit/);
    await expect(gh.get("repos/o/r/b")).rejects.toThrow(/rate limit/);
    expect(waits.reduce((a, b) => a + b, 0)).toBeLessThanOrEqual(600_000);
    expect(waits).toHaveLength(2);
  });
});
