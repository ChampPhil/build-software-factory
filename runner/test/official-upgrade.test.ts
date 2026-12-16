import { execFileSync } from "node:child_process";
import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { gunzipSync, gzipSync } from "node:zlib";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { officialUpgradeFiles, type ChangedFile } from "../src/commands/official-files.js";
import type { GitHub } from "../src/lib/github.js";

const factory = resolve(__dirname, "..", "..");

/** A real install by the real installer, offered to the check as a pull request. */
describe("an official upgrade passes the file lock, an edit does not", () => {
  let root: string;
  let repo: string;
  let upstream: string;
  const installed = new Map<string, Buffer>();

  beforeAll(() => {
    root = mkdtempSync(join(tmpdir(), "bsf-official-"));
    const origin = join(root, "origin.git");
    repo = join(root, "repo");
    const git = (...args: string[]): void => void execFileSync("git", args, { cwd: repo, stdio: "ignore" });
    execFileSync("git", ["init", "--bare", "-b", "main", origin], { stdio: "ignore" });
    execFileSync("git", ["clone", origin, repo], { stdio: "ignore" });
    git("config", "user.name", "t");
    git("config", "user.email", "t@example.com");
    git("commit", "--allow-empty", "-m", "start");
    git("push", "-u", "origin", "main");
    git("remote", "set-head", "origin", "main");
    execFileSync(process.execPath, [join(factory, "cli", "scripts", "install-factory.mjs"), "--into", repo, "--no-branch"], { stdio: "ignore" });
    for (const dir of [".factory/bin", ".factory/prompts", ".github/workflows"]) {
      for (const name of readdirSync(join(repo, dir))) installed.set(`${dir}/${name}`, readFileSync(join(repo, dir, name)));
    }
    upstream = /FACTORY_REPOSITORY:\s*(\S+)/.exec(installed.get(".github/workflows/factory-schedule.yml")!.toString())![1]!;
  }, 60_000);

  afterAll(() => rmSync(root, { recursive: true, force: true }));

  async function accepted(changes: Record<string, Buffer> = {}, head: { ref?: string; fork?: boolean } = {}): Promise<{ official: ReadonlySet<string>; paths: string[] }> {
    const contents = new Map([...installed, ...Object.entries(changes)]);
    const paths = [...contents.keys()];
    const blob = (bytes: Buffer): unknown => ({ content: bytes.toString("base64"), encoding: "base64" });
    const gh = {
      repo: "owner/app",
      get: async (path: string): Promise<unknown> => {
        if (path === `repos/${upstream}/releases/latest`) throw new Error("no release");
        if (path === `repos/${upstream}`) return { default_branch: "main" };
        if (path.startsWith(`repos/${upstream}/commits/`)) return { sha: "abc" };
        if (path.startsWith(`repos/${upstream}/contents/`)) return blob(readFileSync(join(factory, path.split("/contents/")[1]!.split("?")[0]!)));
        if (path.startsWith("repos/owner/app/contents/")) return blob(contents.get(".factory/bin/VERSION")!);
        return blob(contents.get(path.split("/git/blobs/")[1]!.replaceAll("~", "/"))!);
      },
    } as unknown as GitHub;
    const files: ChangedFile[] = paths.map((filename) => ({ filename, status: "modified", sha: filename.replaceAll("/", "~") }));
    const official = await officialUpgradeFiles({
      gh,
      upstream,
      pull: { head: { ref: head.ref ?? "factory/update", sha: "head", repo: { full_name: head.fork ? "stranger/app" : "owner/app" } }, base: { repo: { default_branch: "main" } } },
      files,
    });
    return { official, paths };
  }

  it("accepts every file the installer wrote", async () => {
    const { official, paths } = await accepted();
    expect(paths.filter((p) => !official.has(p))).toEqual([]);
  });

  it("refuses an edited workflow, a new workflow, and a changed runner", async () => {
    const tar = gunzipSync(installed.get(".factory/bin/runner.tgz")!);
    tar[600] = tar[600]! ^ 1;
    const workflow = ".github/workflows/factory-work.yml";
    const { official } = await accepted({
      [workflow]: Buffer.concat([installed.get(workflow)!, Buffer.from("# one more line\n")]),
      ".github/workflows/factory-extra.yml": Buffer.from("on: push\n"),
      ".factory/bin/runner.tgz": gzipSync(tar),
    });
    expect(official.has(workflow)).toBe(false);
    expect(official.has(".github/workflows/factory-extra.yml")).toBe(false);
    expect(official.has(".factory/bin/runner.tgz")).toBe(false);
    expect(official.has(".github/workflows/factory-chat.yml")).toBe(true);
  });

  it("accepts the schedule workflow with the owner's own cron times, and refuses other edits to it", async () => {
    const file = ".github/workflows/factory-schedule.yml";
    const text = installed.get(file)!.toString().replace(/\r\n/g, "\n");
    const moved = text.replace('"0 6 * * *"', '"0 2 * * *"');
    expect((await accepted({ [file]: Buffer.from(moved) })).official.has(file)).toBe(true);
    expect((await accepted({ [file]: Buffer.from(`${moved}# extra\n`) })).official.has(file)).toBe(false);
  });

  it("applies the lock to agent branches and to forks", async () => {
    expect((await accepted({}, { ref: "factory/product_work/x" })).official.size).toBe(0);
    expect((await accepted({}, { fork: true })).official.size).toBe(0);
  });
});
