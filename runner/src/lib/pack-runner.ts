import { createHash } from "node:crypto";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { gzipSync } from "node:zlib";

/**
 * The runner's files packed the way the installer packs them.
 *
 * A repository holds the runner as one archive, `.factory/bin/runner.tgz`,
 * because a linter that walks the repository would otherwise read the
 * runner's JavaScript. The skill's installer (skill/scripts/install-factory.mjs)
 * writes the archive on a person's computer; an upgrade run by the factory
 * writes it here, so both must make an archive with the same files and the same
 * digest. The two are one format kept in two places, because the skill script
 * stands alone (a skill is copied to a person's machine without the runner's
 * source). A test packs with this and unpacks the result.
 */

/** The runner's files that go into the archive, as forward-slash paths under `dir`, sorted as bytes. */
export function runnerTreeFiles(dir: string): string[] {
  const walk = (rel: string): string[] => {
    if (!statSync(join(dir, rel)).isDirectory()) return [rel];
    return readdirSync(join(dir, rel)).flatMap((name) => walk(`${rel}/${name}`));
  };
  return ["bsf.mjs", ...walk("schema"), ...walk("vendor")].sort((a, b) => Buffer.compare(Buffer.from(a), Buffer.from(b)));
}

/** The digest `VERSION` records: the SHA-256 of `<sha256 of file>  <path>` lines for the runner's files. */
export function runnerTreeDigest(dir: string): string {
  const lines = runnerTreeFiles(dir).map((rel) => `${createHash("sha256").update(readFileSync(join(dir, rel))).digest("hex")}  ${rel}\n`);
  return createHash("sha256").update(lines.join("")).digest("hex");
}

/** One tar header block (ustar) for a regular file. */
function tarHeader(path: string, size: number): Buffer {
  let name = path;
  let prefix = "";
  if (Buffer.byteLength(name) > 100) {
    const cut = path
      .split("/")
      .map((_, i, parts) => parts.slice(0, i + 1).join("/"))
      .filter((p) => p !== path && Buffer.byteLength(p) <= 155 && Buffer.byteLength(path.slice(p.length + 1)) <= 100)
      .pop();
    if (cut === undefined) throw new Error(`${path} is too long for a tar header`);
    prefix = cut;
    name = path.slice(cut.length + 1);
  }
  const h = Buffer.alloc(512);
  const put = (text: string, at: number, len: number): void => {
    h.write(text.slice(0, len), at, "latin1");
  };
  const octal = (n: number, len: number): string => `${n.toString(8).padStart(len - 1, "0")}\0`;
  put(name, 0, 100);
  put(octal(0o644, 8), 100, 8);
  put(octal(0, 8), 108, 8);
  put(octal(0, 8), 116, 8);
  put(octal(size, 12), 124, 12);
  put(octal(0, 12), 136, 12);
  put("        ", 148, 8);
  put("0", 156, 1);
  put("ustar\0", 257, 6);
  put("00", 263, 2);
  put(prefix, 345, 155);
  let sum = 0;
  for (const b of h) sum += b;
  put(`${sum.toString(8).padStart(6, "0")}\0 `, 148, 8);
  return h;
}

/**
 * The runner's files as a gzipped tar: bsf.mjs, schema/ and vendor/ at the top
 * level. Sorted names, fixed time, owner and mode and a fixed gzip header, so
 * the same files give the same bytes.
 */
export function packRunner(dir: string): Buffer {
  const parts: Buffer[] = [];
  for (const rel of runnerTreeFiles(dir)) {
    const data = readFileSync(join(dir, rel));
    parts.push(tarHeader(rel, data.length), data, Buffer.alloc((512 - (data.length % 512)) % 512));
  }
  parts.push(Buffer.alloc(1024));
  const gz = gzipSync(Buffer.concat(parts), { level: 9 });
  gz.fill(0, 4, 8);
  gz[9] = 3;
  return gz;
}
