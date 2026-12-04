import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { GitHub } from "../src/lib/github.js";

/**
 * A conditional poll that finds nothing new.
 *
 * `gh api -i` prints the 304's head and then exits 1 ("gh: HTTP 304"). The
 * client treated that exit as a failed request, so a brainstorm `wait` died
 * on its first quiet poll: the live conversation on the ledgerly harness
 * (run 47269950658) hit it between the person's first answer and their second.
 *
 * Runs against a fake `gh` on PATH, as github-send.test.ts does; POSIX only.
 */

let dir: string;
let oldPath: string | undefined;

beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), "bsf-fake-gh-304-"));
  writeFileSync(
    join(dir, "gh"),
    [
      "#!/bin/sh",
      'case "$*" in',
      '  *If-None-Match*) printf \'HTTP/2.0 304 Not Modified\\r\\nEtag: "abc"\\r\\nX-Poll-Interval: 60\\r\\n\\r\\n\'; echo "gh: HTTP 304" >&2; exit 1 ;;',
      '  *missing*) echo "gh: Not Found (HTTP 404)" >&2; exit 1 ;;',
      '  *) printf \'HTTP/2.0 200 OK\\r\\nEtag: "abc"\\r\\n\\r\\n[{"id":1}]\\n\' ;;',
      "esac",
    ].join("\n"),
    { mode: 0o755 },
  );
  oldPath = process.env["PATH"];
  process.env["PATH"] = `${dir}:${oldPath ?? ""}`;
});

afterAll(() => {
  if (oldPath !== undefined) process.env["PATH"] = oldPath;
  rmSync(dir, { recursive: true, force: true });
});

describe.skipIf(process.platform === "win32")("GitHub.getConditional", () => {
  const gh = () => new GitHub({ repo: "owner/repo" });

  it("returns the body and the etag on a 200", async () => {
    const r = await gh().getConditional<{ id: number }[]>("repos/owner/repo/issues/1/comments");
    expect(r.status).toBe(200);
    expect(r.etag).toBe('"abc"');
  });

  it("reads a 304 as nothing new, not as a failed request", async () => {
    const r = await gh().getConditional("repos/owner/repo/issues/1/comments", '"abc"');
    expect(r.status).toBe(304);
    expect(r.etag).toBe('"abc"');
    expect(r.pollAfter).toBe(60);
  });

  it("still fails a request that really failed", async () => {
    await expect(gh().getConditional("repos/owner/repo/missing")).rejects.toThrow(/404/);
  });
});
