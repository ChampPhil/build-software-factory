import { createHash } from "node:crypto";
import { gzipSync } from "node:zlib";

/**
 * The runner's files packed as the installer packs them: a gzipped tar of bsf.mjs and schema/ at the
 * top level. This is the same format cli/scripts/install-factory.mjs writes, so a repository
 * upgraded by the runner and one upgraded by the installer hold the same runner, and the policy
 * check (which reads the archive's contents, not its bytes) accepts both.
 */

const byBytes = (a: string, b: string): number => Buffer.compare(Buffer.from(a), Buffer.from(b));

/** The SHA-256 of `<sha256 of file>  <path>` lines, sorted as bytes: what `sha256sum` prints, and what VERSION records. */
export function runnerTreeDigest(files: ReadonlyMap<string, Buffer>): string {
  const lines = [...files.keys()].sort(byBytes).map((rel) => `${createHash("sha256").update(files.get(rel)!).digest("hex")}  ${rel}\n`);
  return createHash("sha256").update(lines.join("")).digest("hex");
}

function tarHeader(path: string, size: number): Buffer {
  let name = path;
  let prefix = "";
  if (Buffer.byteLength(name) > 100) {
    const cut = path.split("/").map((_, i, parts) => parts.slice(0, i + 1).join("/")).filter((p) => p !== path && Buffer.byteLength(p) <= 155 && Buffer.byteLength(path.slice(p.length + 1)) <= 100).pop();
    if (cut === undefined) throw new Error(`${path} is too long for a tar header`);
    prefix = cut;
    name = path.slice(cut.length + 1);
  }
  const h = Buffer.alloc(512);
  const put = (text: string, at: number, len: number): void => void h.write(text.slice(0, len), at, "latin1");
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

/** The archive for `files` (paths with forward slashes). */
export function packRunner(files: ReadonlyMap<string, Buffer>): Buffer {
  const parts: Buffer[] = [];
  for (const rel of [...files.keys()].sort(byBytes)) {
    const data = files.get(rel)!;
    parts.push(tarHeader(rel, data.length), data, Buffer.alloc((512 - (data.length % 512)) % 512));
  }
  parts.push(Buffer.alloc(1024));
  const gz = gzipSync(Buffer.concat(parts), { level: 9 });
  gz.fill(0, 4, 8);
  gz[9] = 3;
  return gz;
}
