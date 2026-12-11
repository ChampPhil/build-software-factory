import { blank, drawText, paste, resize, stampBand, textWidth, type Rgb } from "./look.js";

/**
 * Contact sheets: many frames, or many pictures, on one image that can be
 * looked at once. Everything here is pure; the callers fetch the frames.
 */

/** The most frames one sheet holds. */
export const MAX_TILES = 24;
export const DEFAULT_TILES = 8;
const BACKGROUND: readonly [number, number, number] = [32, 32, 32];
const TEXT: readonly [number, number, number] = [255, 255, 255];
const GAP = 8;
const LABEL_SCALE = 2;
const SHEET_MAX_WIDTH = 1800;

export function fmtTime(seconds: number): string {
  const whole = Math.floor(seconds);
  const frac = seconds - whole;
  const m = Math.floor(whole / 60);
  const s = String(whole % 60).padStart(2, "0");
  return `${m}:${s}${frac >= 0.05 ? `.${Math.round(frac * 10) % 10}` : ""}`;
}

/** How many frames to take from a recording: eight, more when it is long, never more than the cap. */
export function tileCountFor(seconds: number): number {
  return Math.min(MAX_TILES, Math.max(DEFAULT_TILES, Math.ceil(seconds / 10)));
}

/** `n` moments spread evenly over the whole length (the middle of each equal slice). */
export function evenTimes(seconds: number, n: number): number[] {
  return Array.from({ length: n }, (_, i) => ((i + 0.5) / n) * seconds);
}

/** The first and the last third of the recording both have a frame on the sheet. */
export function coversFullLength(times: readonly number[], seconds: number): boolean {
  if (seconds <= 0 || times.length === 0) return false;
  return times.some((t) => t <= seconds / 3) && times.some((t) => t >= (2 * seconds) / 3);
}

/** How different two pictures are, from 0 (the same) to 1, over a small copy of each. */
export function frameDifference(a: Rgb, b: Rgb): number {
  const w = 64;
  const h = 36;
  const x = resize(a, w, h).data;
  const y = resize(b, w, h).data;
  let sum = 0;
  for (let i = 0; i < x.length; i++) sum += Math.abs(x[i]! - y[i]!);
  return sum / x.length / 255;
}

/** Frames this alike are the same moment as far as a viewer can tell. */
export const SAME_FRAME_LIMIT = 0.003;

export function parseSeconds(text: string): number | null {
  const m = /^(?:(\d+):)?(\d+(?:\.\d+)?)s?$/.exec(text.trim());
  if (m === null) return null;
  const v = Number(m[2]) + (m[1] === undefined ? 0 : Number(m[1]) * 60);
  return Number.isFinite(v) ? v : null;
}

export function parseTimes(text: string): number[] | null {
  const parts = text.split(",").map((p) => parseSeconds(p));
  return parts.length > 0 && parts.every((p): p is number => p !== null) ? parts : null;
}

export function parseGrid(text: string): { cols: number; rows: number } | null {
  const m = /^(\d+)x(\d+)$/i.exec(text.trim());
  if (m === null) return null;
  const cols = Number(m[1]);
  const rows = Number(m[2]);
  return cols >= 1 && rows >= 1 && cols * rows <= MAX_TILES ? { cols, rows } : null;
}

export interface Crop {
  readonly w: number;
  readonly h: number;
  readonly x: number;
  readonly y: number;
}

/** `WxH+X+Y`, or `WxH` for the top-left corner. */
export function parseCrop(text: string): Crop | null {
  const m = /^(\d+)x(\d+)(?:\+(\d+)\+(\d+))?$/i.exec(text.trim());
  if (m === null) return null;
  const crop = { w: Number(m[1]), h: Number(m[2]), x: Number(m[3] ?? 0), y: Number(m[4] ?? 0) };
  return crop.w >= 2 && crop.h >= 2 ? crop : null;
}

export interface Tile {
  readonly img: Rgb;
  readonly label: string;
}

/** Tiles in a grid with a label above each, a header line on top, and the code bar added below. */
export function layoutSheet(tiles: readonly Tile[], cols: number, header: string, code: string): Rgb {
  const c = Math.max(1, Math.min(cols, tiles.length));
  const natural = Math.max(...tiles.map((t) => t.img.width));
  const tw = Math.max(120, Math.min(natural, Math.floor((SHEET_MAX_WIDTH - GAP * (c + 1)) / c)));
  const sized = tiles.map((t) => ({ ...t, img: resize(t.img, tw, Math.max(1, Math.round((t.img.height * tw) / t.img.width))) }));
  const labelH = 7 * LABEL_SCALE + GAP;
  const headerH = 7 * LABEL_SCALE + GAP * 2;
  const rows: Tile[][] = [];
  for (let i = 0; i < sized.length; i += c) rows.push(sized.slice(i, i + c));
  const rowH = rows.map((r) => labelH + Math.max(...r.map((t) => t.img.height)) + GAP);
  const width = GAP + c * (tw + GAP);
  const height = headerH + rowH.reduce((a, b) => a + b, 0);
  const canvas = blank(Math.max(width, textWidth(header, LABEL_SCALE) + 2 * GAP), height, BACKGROUND);
  drawText(canvas, GAP, GAP, header, LABEL_SCALE, [255, 215, 0]);
  let y = headerH;
  rows.forEach((r, ri) => {
    r.forEach((t, ci) => {
      const x = GAP + ci * (tw + GAP);
      drawText(canvas, x, y, t.label, LABEL_SCALE, TEXT);
      paste(canvas, t.img, x, y + labelH);
    });
    y += rowH[ri]!;
  });
  return stampBand(canvas, code);
}

export interface VideoSheet {
  readonly sheet: Rgb;
  /** Frames taken. */
  readonly sampled: number;
  /** Frames shown: near-identical neighbours are folded into one tile. */
  readonly shown: number;
  /** The first and last third of the recording are both on the sheet. */
  readonly covers: boolean;
  readonly times: readonly number[];
  /** A sentence about the recording never changing, or "" when it does. */
  readonly note: string;
}

/**
 * A sheet for a recording. `grab` returns the frame at a moment, or null.
 * With `foldSame`, a frame that looks like the one before it is not shown again:
 * the tile before it says how long it stayed that way.
 */
export function buildVideoSheet(
  name: string,
  seconds: number,
  times: readonly number[],
  grab: (t: number) => Rgb | null,
  opts: { readonly foldSame: boolean; readonly cols?: number; readonly code: string },
): VideoSheet | null {
  const got: { t: number; img: Rgb }[] = [];
  for (const t of times) {
    const img = grab(t);
    if (img !== null) got.push({ t, img });
  }
  if (got.length === 0) return null;
  const tiles: { from: number; until: number; img: Rgb }[] = [];
  for (const g of got) {
    const last = tiles[tiles.length - 1];
    if (opts.foldSame && last !== undefined && frameDifference(last.img, g.img) < SAME_FRAME_LIMIT) last.until = g.t;
    else tiles.push({ from: g.t, until: g.t, img: g.img });
  }
  const covers = coversFullLength(got.map((g) => g.t), seconds);
  const note =
    got.length >= 3 && tiles.length === 1
      ? `Only 1 of ${got.length} frames differs: the recording never changes visibly.`
      : got.length >= 4 && tiles.length <= Math.ceil(got.length / 4)
        ? `Only ${tiles.length} of ${got.length} frames differ: the recording hardly changes.`
        : "";
  const header = `${name.replace(/^.*[\\/]/, "")}  ${tiles.length} OF ${got.length} FRAMES  ${fmtTime(got[0]!.t)} TO ${fmtTime(got[got.length - 1]!.t)} OF ${fmtTime(seconds)}${note === "" ? "" : "  NEVER CHANGES"}`;
  const cols = opts.cols ?? (tiles.length <= 4 ? tiles.length : tiles.length <= 6 ? 3 : 4);
  const sheet = layoutSheet(
    tiles.map((t) => ({ img: t.img, label: t.until > t.from ? `${fmtTime(t.from)} TO ${fmtTime(t.until)}` : fmtTime(t.from) })),
    cols,
    header,
    opts.code,
  );
  return { sheet, sampled: got.length, shown: tiles.length, covers, times: got.map((g) => g.t), note };
}
