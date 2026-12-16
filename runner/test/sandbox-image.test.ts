import { describe, expect, it, vi } from "vitest";

const calls: { args: string[]; anonymous: boolean }[] = [];
let works: (anonymous: boolean) => boolean = () => true;

vi.mock("node:child_process", async (orig) => ({
  ...(await orig<typeof import("node:child_process")>()),
  execFileSync: (_file: string, args: string[], opts: { env: NodeJS.ProcessEnv }) => {
    const anonymous = opts.env["DOCKER_CONFIG"]?.includes("bsf-docker-") ?? false;
    calls.push({ args, anonymous });
    if (args[0] === "image" || !works(anonymous)) {
      throw Object.assign(new Error("Command failed"), { stderr: "authentication required - incorrect username or password" });
    }
    return "";
  },
}));

const { pullImage } = await import("../src/sandbox/supervisor.js");

describe("downloading a service image", () => {
  it("tries again with no login when the machine's own login is rejected", () => {
    calls.length = 0;
    works = (anonymous) => anonymous;
    pullImage("db:1");
    expect(calls.filter((c) => c.args[0] === "pull").map((c) => c.anonymous)).toEqual([false, true]);
  });

  it("says what docker said when both ways fail", () => {
    works = () => false;
    expect(() => pullImage("db:1")).toThrow(/Could not download the "db:1" image.*incorrect username or password/);
  });
});
