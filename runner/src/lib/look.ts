import { spawnSync } from "node:child_process";
import { createHash, randomInt } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { deflateSync } from "node:zlib";
import { decodePng } from "./artifact-honesty.js";
import { MANIFEST_PATH, emptyManifest, parseManifest, type EvidenceManifest, type Look } from "./evidence-manifest.js";

/**
 * Looking at a picture, made provable without reading anyone's tool log.
 *
 * `bsf look` writes a copy of the picture with a bar added below it. The bar
 * holds a short random code. A model that really opened the copy can read the
 * code back; one that did not cannot. The role's own manifest keeps a receipt
 * (the picture's hash, a hash of the code, the time), so `bsf evidence add` can
 * check the code without the code itself ever being written down.
 *
 * Pictures are drawn here, with a small built-in font, so no image library is
 * needed and the result is the same on every machine.
 */

/* ------------------------------------------------------------------ pixels */

export interface Rgb {
  readonly width: number;
  readonly height: number;
  /** width * height * 3 bytes, row by row. */
  readonly data: Buffer;
}

/** The picture's pixels as RGB, or null when this reader cannot (palette, 16-bit, interlaced, not a PNG). */
export function pngToRgb(buf: Buffer): Rgb | null {
  const png = decodePng(buf);
  if (png === null || png.colorType === 3) return null;
  const { width, height, channels, rows } = png;
  const data = Buffer.alloc(width * height * 3);
  for (let y = 0; y < height; y++) {
    const row = rows[y]!;
    for (let x = 0; x < width; x++) {
      const o = (y * width + x) * 3;
      const i = x * channels;
      let r: number, g: number, b: number;
      if (channels === 1 || channels === 2) r = g = b = row[i]!;
      else {
        r = row[i]!;
        g = row[i + 1]!;
        b = row[i + 2]!;
      }
      if (channels === 2 || channels === 4) {
        const a = row[i + channels - 1]! / 255;
        r = Math.round(r * a + 255 * (1 - a));
        g = Math.round(g * a + 255 * (1 - a));
        b = Math.round(b * a + 255 * (1 - a));
      }
      data[o] = r;
      data[o + 1] = g;
      data[o + 2] = b;
    }
  }
  return { width, height, data };
}

const CRC = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();

function crc32(buf: Buffer): number {
  let c = 0xffffffff;
  for (const b of buf) c = CRC[(c ^ b) & 0xff]! ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

/** An 8-bit RGB PNG. */
export function encodePng(img: Rgb): Buffer {
  const { width, height, data } = img;
  const stride = width * 3;
  const raw = Buffer.alloc((stride + 1) * height);
  for (let y = 0; y < height; y++) data.copy(raw, y * (stride + 1) + 1, y * stride, (y + 1) * stride);
  const chunk = (type: string, body: Buffer): Buffer => {
    const len = Buffer.alloc(4);
    len.writeUInt32BE(body.length);
    const typed = Buffer.concat([Buffer.from(type, "latin1"), body]);
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(crc32(typed));
    return Buffer.concat([len, typed, crc]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = 2;
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", ihdr),
    chunk("IDAT", deflateSync(raw)),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

/** Any picture ffmpeg can read, as PNG bytes; null when ffmpeg is missing or cannot read it. */
function viaFfmpeg(file: string): Buffer | null {
  const dir = mkdtempSync(join(tmpdir(), "bsf-look-"));
  try {
    const out = join(dir, "x.png");
    const r = spawnSync("ffmpeg", ["-y", "-v", "error", "-i", file, "-frames:v", "1", "-pix_fmt", "rgb24", out], { timeout: 60_000 });
    return r.status === 0 && existsSync(out) ? readFileSync(out) : null;
  } catch {
    return null;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/** A picture file as RGB. A JPEG (or a PNG this reader cannot decode) goes through ffmpeg, when it is there. */
export function readImage(file: string): Rgb | null {
  let bytes: Buffer;
  try {
    bytes = readFileSync(file);
  } catch {
    return null;
  }
  const direct = pngToRgb(bytes);
  if (direct !== null) return direct;
  const converted = viaFfmpeg(file);
  return converted === null ? null : pngToRgb(converted);
}

/** Shrink by averaging, so thin lines survive. */
export function resize(src: Rgb, width: number, height: number): Rgb {
  if (width === src.width && height === src.height) return src;
  const data = Buffer.alloc(width * height * 3);
  for (let y = 0; y < height; y++) {
    const y0 = Math.floor((y * src.height) / height);
    const y1 = Math.max(y0 + 1, Math.floor(((y + 1) * src.height) / height));
    for (let x = 0; x < width; x++) {
      const x0 = Math.floor((x * src.width) / width);
      const x1 = Math.max(x0 + 1, Math.floor(((x + 1) * src.width) / width));
      let r = 0, g = 0, b = 0, n = 0;
      for (let yy = y0; yy < y1 && yy < src.height; yy++) {
        for (let xx = x0; xx < x1 && xx < src.width; xx++) {
          const i = (yy * src.width + xx) * 3;
          r += src.data[i]!;
          g += src.data[i + 1]!;
          b += src.data[i + 2]!;
          n++;
        }
      }
      const o = (y * width + x) * 3;
      data[o] = Math.round(r / n);
      data[o + 1] = Math.round(g / n);
      data[o + 2] = Math.round(b / n);
    }
  }
  return { width, height, data };
}

export function blank(width: number, height: number, colour: readonly [number, number, number]): Rgb {
  const data = Buffer.alloc(width * height * 3);
  for (let i = 0; i < data.length; i += 3) data.set(colour, i);
  return { width, height, data };
}

/** Copy `src` into `dst` at x, y (clipped). */
export function paste(dst: Rgb, src: Rgb, x: number, y: number): void {
  for (let yy = 0; yy < src.height; yy++) {
    const dy = y + yy;
    if (dy < 0 || dy >= dst.height) continue;
    const w = Math.min(src.width, dst.width - x);
    if (w <= 0) continue;
    src.data.copy(dst.data, (dy * dst.width + x) * 3, yy * src.width * 3, (yy * src.width + w) * 3);
  }
}

/* -------------------------------------------------------------------- text */

const G: Record<string, string> = {
  A: "01110 10001 10001 11111 10001 10001 10001", B: "11110 10001 10001 11110 10001 10001 11110",
  C: "01110 10001 10000 10000 10000 10001 01110", D: "11110 10001 10001 10001 10001 10001 11110",
  E: "11111 10000 10000 11110 10000 10000 11111", F: "11111 10000 10000 11110 10000 10000 10000",
  G: "01110 10001 10000 10111 10001 10001 01111", H: "10001 10001 10001 11111 10001 10001 10001",
  I: "01110 00100 00100 00100 00100 00100 01110", J: "00111 00010 00010 00010 00010 10010 01100",
  K: "10001 10010 10100 11000 10100 10010 10001", L: "10000 10000 10000 10000 10000 10000 11111",
  M: "10001 11011 10101 10101 10001 10001 10001", N: "10001 11001 10101 10011 10001 10001 10001",
  O: "01110 10001 10001 10001 10001 10001 01110", P: "11110 10001 10001 11110 10000 10000 10000",
  Q: "01110 10001 10001 10001 10101 10010 01101", R: "11110 10001 10001 11110 10100 10010 10001",
  S: "01111 10000 10000 01110 00001 00001 11110", T: "11111 00100 00100 00100 00100 00100 00100",
  U: "10001 10001 10001 10001 10001 10001 01110", V: "10001 10001 10001 10001 10001 01010 00100",
  W: "10001 10001 10001 10101 10101 10101 01010", X: "10001 10001 01010 00100 01010 10001 10001",
  Y: "10001 10001 01010 00100 00100 00100 00100", Z: "11111 00001 00010 00100 01000 10000 11111",
  "0": "01110 10001 10011 10101 11001 10001 01110", "1": "00100 01100 00100 00100 00100 00100 01110",
  "2": "01110 10001 00001 00010 00100 01000 11111", "3": "11110 00001 00001 01110 00001 00001 11110",
  "4": "00010 00110 01010 10010 11111 00010 00010", "5": "11111 10000 11110 00001 00001 10001 01110",
  "6": "00110 01000 10000 11110 10001 10001 01110", "7": "11111 00001 00010 00100 01000 01000 01000",
  "8": "01110 10001 10001 01110 10001 10001 01110", "9": "01110 10001 10001 01111 00001 00010 01100",
  ":": "00000 00100 00100 00000 00100 00100 00000", ".": "00000 00000 00000 00000 00000 01100 01100",
  "-": "00000 00000 00000 11111 00000 00000 00000", "/": "00001 00001 00010 00100 01000 10000 10000",
  _: "00000 00000 00000 00000 00000 00000 11111", "%": "11001 11010 00010 00100 01000 01011 10011", "+": "00000 00100 00100 11111 00100 00100 00000",
};

/** Pixels one line of text takes at a scale (each font cell is `scale` pixels). */
export function textWidth(text: string, scale: number): number {
  return text.length === 0 ? 0 : (text.length * 6 - 1) * scale;
}

/** Draw upper-case text (other letters are shown upper-case; unknown marks are blank). */
export function drawText(img: Rgb, x: number, y: number, text: string, scale: number, colour: readonly [number, number, number]): void {
  let cx = x;
  for (const ch of text.toUpperCase()) {
    const glyph = G[ch];
    if (glyph !== undefined) {
      glyph.split(" ").forEach((row, gy) => {
        for (let gx = 0; gx < 5; gx++) {
          if (row[gx] !== "1") continue;
          for (let sy = 0; sy < scale; sy++) {
            for (let sx = 0; sx < scale; sx++) {
              const px = cx + gx * scale + sx;
              const py = y + gy * scale + sy;
              if (px < 0 || py < 0 || px >= img.width || py >= img.height) continue;
              img.data.set(colour, (py * img.width + px) * 3);
            }
          }
        }
      });
    }
    cx += 6 * scale;
  }
}

/* -------------------------------------------------------------------- code */

/** No 0/O, 1/I, 5/S, 2/Z, 8/B, G/Q or other pairs a reader mixes up. */
export const CODE_ALPHABET = "ACDEFHJKLMNPRTUVWXY34679";
export const CODE_LENGTH = 4;

/** A fresh code, from the system's secure random source. */
export function newCode(): string {
  let c = "";
  for (let i = 0; i < CODE_LENGTH; i++) c += CODE_ALPHABET[randomInt(CODE_ALPHABET.length)]!;
  return c;
}

/** What a person or model typed, made comparable. */
export function normaliseCode(typed: string): string {
  return typed.toUpperCase().replace(/[^A-Z0-9]/g, "");
}

export function sha256Bytes(b: Buffer): string {
  return createHash("sha256").update(b).digest("hex");
}

export function sha256File(file: string): string {
  return sha256Bytes(readFileSync(file));
}

/** What the manifest keeps in place of a code: only useful to someone who already has the code and the picture. */
export function codeHash(sha256: string, code: string): string {
  return createHash("sha256").update(`${sha256}:${normaliseCode(code)}`).digest("hex");
}

/**
 * The picture with a bar added below it. Nothing of the picture is covered:
 * the result is taller than the picture, and its top part is the picture.
 */
export function stampBand(img: Rgb, code: string, note = "OPEN THIS COPY. READ THE CODE"): Rgb {
  const scale = Math.max(4, Math.min(12, Math.round(img.width / 100)));
  const pad = scale * 2;
  const band = 7 * scale + 2 * pad;
  const codeW = textWidth(code, scale);
  const width = Math.max(img.width, codeW + 2 * pad);
  const out = blank(width, img.height + band, [0, 0, 0]);
  paste(out, img, 0, 0);
  drawText(out, pad, img.height + pad, code, scale, [255, 255, 255]);
  const small = Math.max(1, Math.floor(scale / 3));
  const noteX = pad + codeW + pad * 2;
  if (noteX + textWidth(note, small) <= width - pad) drawText(out, noteX, img.height + Math.floor((band - 7 * small) / 2), note, small, [255, 215, 0]);
  return out;
}

/* ------------------------------------------------------------------- facts */

export interface Strip {
  readonly side: "top" | "bottom" | "left" | "right";
  /** How many pixels deep the flat strip is. */
  readonly pixels: number;
  /** Share of the picture's width (left, right) or height (top, bottom). */
  readonly fraction: number;
  readonly colour: string;
}

export interface Facts {
  readonly width: number;
  readonly height: number;
  /** Share of the picture covered by its most common colour. */
  readonly flatFraction: number;
  /** Share of the height, from the bottom up, where every row is one flat colour. */
  readonly emptyBottom: number;
  readonly strips: readonly Strip[];
}

/** A strip this thin is a border, not a gap. */
export const STRIP_MIN_FRACTION = 0.015;
const STRIP_MIN_PIXELS = 4;

const hex = (r: number, g: number, b: number): string => `#${[r, g, b].map((n) => n.toString(16).padStart(2, "0")).join("")}`;

/**
 * Measurements of a picture, not judgements. `tolerance` is how far apart two
 * colours may be and still count as the same flat colour (0 for a PNG, a few
 * steps for a picture that was compressed).
 */
export function measure(img: Rgb, tolerance = 0): Facts {
  const { width, height, data } = img;
  const near = (i: number, ref: number): boolean =>
    Math.abs(data[i]! - data[ref]!) <= tolerance && Math.abs(data[i + 1]! - data[ref + 1]!) <= tolerance && Math.abs(data[i + 2]! - data[ref + 2]!) <= tolerance;
  const q = tolerance > 0 ? 3 : 0;
  const seen = new Map<number, number>();
  for (let i = 0; i < data.length; i += 3) {
    const k = ((data[i]! >> q) << 16) | ((data[i + 1]! >> q) << 8) | (data[i + 2]! >> q);
    seen.set(k, (seen.get(k) ?? 0) + 1);
  }
  let top = 0;
  for (const n of seen.values()) top = Math.max(top, n);

  /** How many lines in from a side are each one flat colour, the same colour as the edge line. */
  const depth = (side: "top" | "bottom" | "left" | "right"): number => {
    const vertical = side === "left" || side === "right";
    const lines = vertical ? width : height;
    const len = vertical ? height : width;
    const at = (line: number, k: number): number => (vertical ? (k * width + line) * 3 : (line * width + k) * 3);
    const edge = side === "top" || side === "left" ? 0 : lines - 1;
    const step = side === "top" || side === "left" ? 1 : -1;
    const ref = at(edge, 0);
    let n = 0;
    for (let line = edge; line >= 0 && line < lines; line += step) {
      let flat = true;
      for (let k = 0; k < len && flat; k++) flat = near(at(line, k), ref);
      if (!flat) break;
      n++;
    }
    return n;
  };
  const strips: Strip[] = [];
  for (const side of ["top", "left", "right"] as const) {
    const px = depth(side);
    const total = side === "top" ? height : width;
    if (px >= total) continue; // the whole picture is flat: said by the flat share
    if (px < STRIP_MIN_PIXELS || px / total < STRIP_MIN_FRACTION) continue;
    const i = side === "right" ? (width - 1) * 3 : 0;
    strips.push({ side, pixels: px, fraction: px / total, colour: hex(data[i]!, data[i + 1]!, data[i + 2]!) });
  }
  const bottom = depth("bottom");
  return { width, height, flatFraction: top / (width * height), emptyBottom: bottom >= height ? 1 : bottom / height, strips };
}

const pct = (f: number): string => `${Math.round(f * 100)}%`;

/** The facts, in plain sentences. They are measurements and say nothing about whether the picture is right. */
export function factLines(f: Facts): string[] {
  const out = [`Size: ${f.width} by ${f.height} pixels.`];
  out.push(`One flat colour covers ${pct(f.flatFraction)} of the picture.`);
  out.push(f.emptyBottom >= 0.02 ? `The bottom ${pct(f.emptyBottom)} of the picture is one flat colour, edge to edge.` : "The bottom of the picture is not flat: there is something down to the last rows.");
  const side = f.strips.map((s) => `${s.side} edge, ${s.pixels} px (${pct(s.fraction)}), colour ${s.colour}`);
  out.push(side.length === 0 ? "No flat strip sits along the top, left or right edge." : `Flat strips along an edge: ${side.join("; ")}.`);
  return out;
}

/**
 * Reminders, when the facts do not fit the claim being made. Printed only; nothing is refused on them.
 */
export function conflictsWith(observed: string, f: Facts): string[] {
  if (observed !== "holds") return [];
  const out: string[] = [];
  if (f.emptyBottom >= 0.2) out.push(`You said this holds, but the measurements say the bottom ${pct(f.emptyBottom)} of the picture is empty. Check that the page is meant to end there.`);
  for (const s of f.strips) {
    if (s.side !== "top" && s.fraction >= 0.02) out.push(`You said this holds, but a flat strip ${s.pixels} px wide runs along the ${s.side} edge. Check that it is meant to be there.`);
  }
  if (f.flatFraction >= 0.6) out.push(`You said this holds, but one flat colour covers ${pct(f.flatFraction)} of the picture. Check that the page really shows what you claim.`);
  return out;
}

/* ---------------------------------------------------------------- receipts */

/** Read a role's manifest from its directory; empty when there is none. */
export function loadManifest(dir: string): { ok: true; manifest: EvidenceManifest } | { ok: false; error: string } {
  const path = join(dir, MANIFEST_PATH);
  if (!existsSync(path)) return { ok: true, manifest: emptyManifest() };
  const parsed = parseManifest(readFileSync(path, "utf8"));
  return parsed.ok ? { ok: true, manifest: parsed.manifest } : { ok: false, error: `${MANIFEST_PATH} is not a valid manifest: ${parsed.errors.join("; ")}` };
}

export function saveManifest(dir: string, manifest: EvidenceManifest): void {
  const path = join(dir, MANIFEST_PATH);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, `${JSON.stringify(manifest, null, 2)}\n`);
}

const MAX_LOOKS = 200;

/** A receipt for each picture hash: it was shown with this code, now. Only a hash of the code is kept. */
export function withLooks(manifest: EvidenceManifest, sources: readonly string[], code: string, now: string, sheet?: string): EvidenceManifest {
  const added: Look[] = [...new Set(sources)].map((sha256) => ({ sha256, code_hash: codeHash(sha256, code), looked_at: now, ...(sheet === undefined ? {} : { sheet }) }));
  return { ...manifest, looks: [...(manifest.looks ?? []), ...added].slice(-MAX_LOOKS) };
}

export function recordLooks(dir: string, sources: readonly string[], code: string, now: string, sheet?: string): { ok: true } | { ok: false; error: string } {
  const m = loadManifest(dir);
  if (!m.ok) return m;
  saveManifest(dir, withLooks(m.manifest, sources, code, now, sheet));
  return { ok: true };
}

export type LookCheck =
  | { readonly state: "looked"; readonly at: string }
  | { readonly state: "no_receipt" }
  | { readonly state: "no_code" }
  | { readonly state: "wrong_code" };

/** Whether `code` was issued for this exact picture (by its hash). */
export function checkLook(manifest: EvidenceManifest, sha256: string, code: string | undefined): LookCheck {
  const mine = (manifest.looks ?? []).filter((l) => l.sha256 === sha256);
  if (mine.length === 0) return { state: "no_receipt" };
  if (code === undefined || normaliseCode(code) === "") return { state: "no_code" };
  const want = codeHash(sha256, code);
  const hit = mine.find((l) => l.code_hash === want);
  return hit === undefined ? { state: "wrong_code" } : { state: "looked", at: hit.looked_at };
}
