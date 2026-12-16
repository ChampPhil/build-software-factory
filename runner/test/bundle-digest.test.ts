import { createHash } from "node:crypto";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";

const bundle = resolve(__dirname, "..", "..", "cli", "runner");
const sha = (data: Buffer | string): string => createHash("sha256").update(data).digest("hex");

function walk(rel: string): string[] {
  const abs = join(bundle, rel);
  return statSync(abs).isDirectory() ? readdirSync(abs).flatMap((name) => walk(`${rel}/${name}`)) : [rel];
}

describe("the shipped runner", () => {
  // Hashed with LF line endings, which is how git stores the files and how every other machine gets them.
  // The files on this machine may differ, so reading them as they are would hide a wrong VERSION.
  it("matches its VERSION as git stores it", () => {
    const lines = ["bsf.mjs", ...walk("schema")]
      .sort((a, b) => Buffer.compare(Buffer.from(a), Buffer.from(b)))
      .map((rel) => `${sha(Buffer.from(readFileSync(join(bundle, rel), "latin1").replace(/\r\n/g, "\n"), "latin1"))}  ${rel}\n`);
    const recorded = readFileSync(join(bundle, "VERSION"), "utf8").trim().split(" ")[1];
    expect(sha(lines.join("")).slice(0, 12), "run `npm -w @bsf/runner run bundle` and `npm run bundle:cli`").toBe(recorded);
  });
});
