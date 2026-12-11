import { describe, expect, it, vi, beforeAll } from "vitest";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";

vi.mock("../src/lib/look.js", async (orig) => ({ ...(await orig<typeof import("../src/lib/look.js")>()), newCode: () => "ACDE" }));

import { addToManifestFile } from "../src/commands/evidence-command.js";
import { sheetCommand } from "../src/commands/sheet-command.js";
import { encodePng, pngToRgb, sha256File, type Rgb } from "../src/lib/look.js";
import { parseManifest } from "../src/lib/evidence-manifest.js";
import { hasTool, processRecordings } from "../src/lib/recordings.js";
import { coversFullLength, evenTimes, parseCrop, parseGrid, parseTimes, tileCountFor } from "../src/lib/sheet.js";

const haveFfmpeg = hasTool("ffmpeg") && hasTool("ffprobe");
const scratch = mkdtempSync(join(tmpdir(), "bsf-sheet-"));
const moving = join(scratch, "moving.mp4");
const still = join(scratch, "still.mp4");

beforeAll(() => {
  if (!haveFfmpeg) return;
  spawnSync("ffmpeg", ["-y", "-f", "lavfi", "-i", "testsrc=size=320x240:rate=10:duration=12", "-pix_fmt", "yuv420p", moving]);
  spawnSync("ffmpeg", ["-y", "-f", "lavfi", "-i", "color=c=0x3366aa:size=320x240:rate=10:duration=12", "-pix_fmt", "yuv420p", still]);
});

function run(files: string[], args: Record<string, unknown>): { code: number; out: string; err: string } {
  let out = "";
  let err = "";
  const wo = process.stdout.write.bind(process.stdout);
  const we = process.stderr.write.bind(process.stderr);
  process.stdout.write = ((s: string) => ((out += s), true));
  process.stderr.write = ((s: string) => ((err += s), true));
  try {
    return { code: sheetCommand(files, args), out, err };
  } finally {
    process.stdout.write = wo;
    process.stderr.write = we;
  }
}

const picture = (w: number, h: number, seed: number): Rgb => {
  const data = Buffer.alloc(w * h * 3);
  for (let i = 0; i < data.length; i += 3) data.set([(i * seed) % 256, (i * 3 + seed) % 256, 50], i);
  return { width: w, height: h, data };
};

describe("sheet arguments and the full-length rule", () => {
  it("reads times, grids and crops", () => {
    expect(parseTimes("3s,9s,20s")).toEqual([3, 9, 20]);
    expect(parseTimes("x")).toBeNull();
    expect(parseGrid("4x3")).toEqual({ cols: 4, rows: 3 });
    expect(parseGrid("9x9")).toBeNull();
    expect(parseCrop("640x360+10+20")).toEqual({ w: 640, h: 360, x: 10, y: 20 });
  });
  it("covers a recording only with frames from both its first and its last third", () => {
    expect(coversFullLength(evenTimes(60, 8), 60)).toBe(true);
    expect(coversFullLength([1, 2, 3, 4], 60)).toBe(false);
    expect(coversFullLength([50, 55], 60)).toBe(false);
    expect(coversFullLength([5, 55], 60)).toBe(true);
    expect(tileCountFor(30)).toBe(8);
    expect(tileCountFor(100000)).toBe(24);
  });
});

describe("bsf sheet of pictures", () => {
  it("lines pictures up with labels and gives each one's hash a receipt", () => {
    const dir = mkdtempSync(join(tmpdir(), "bsf-sheetimg-"));
    writeFileSync(join(dir, "a.png"), encodePng(picture(200, 300, 3)));
    writeFileSync(join(dir, "b.png"), encodePng(picture(120, 300, 7)));
    const r = run(["a.png", "b.png"], { dir, label: "phone,tablet" });
    expect(r.code).toBe(0);
    expect(r.out).toContain("Sheet:");
    const sheet = pngToRgb(readFileSync(join(dir, "looks", "a.sheet.png")))!;
    expect(sheet.width).toBeGreaterThan(200);
    const m = parseManifest(readFileSync(join(dir, "evidence", "manifest.json"), "utf8"));
    expect(m.ok && m.manifest.looks?.map((l) => l.sha256).sort()).toEqual([sha256File(join(dir, "a.png")), sha256File(join(dir, "b.png"))].sort());
    const rec = addToManifestFile(dir, { role: "builder", kind: "screenshot", file: "b.png", observed: "informational", line: "The tablet size.", commit: "c", seen: "ACDE" });
    expect(rec.ok && rec.manifest.artifacts[0]).toMatchObject({ looked: true });
  });
});

describe.skipIf(!haveFfmpeg)("bsf sheet of a recording", () => {
  it("covers the whole length, gives a receipt, and the recording can then be recorded as looked at", () => {
    const dir = mkdtempSync(join(tmpdir(), "bsf-sheetvid-"));
    writeFileSync(join(dir, "m.mp4"), readFileSync(moving));
    const r = run(["m.mp4"], { dir });
    expect(r.code).toBe(0);
    expect(r.out).toContain("Frames:");
    expect(existsSync(join(dir, "looks", "m.sheet.png"))).toBe(true);
    const rec = addToManifestFile(dir, { role: "builder", kind: "recording", file: "m.mp4", observed: "holds", line: "The walkthrough.", commit: "c", seen: "ACDE" });
    expect(rec.ok && rec.manifest.artifacts[0]).toMatchObject({ looked: true, observed: "holds" });
  });

  it("does not count a sheet that has only the start of the recording", () => {
    const dir = mkdtempSync(join(tmpdir(), "bsf-sheetpart-"));
    writeFileSync(join(dir, "m.mp4"), readFileSync(moving));
    const r = run(["m.mp4"], { dir, at: "1s,2s,3s" });
    expect(r.code).toBe(0);
    expect(r.out).toContain("does not count as a look");
    expect(existsSync(join(dir, "evidence", "manifest.json"))).toBe(false);
    const rec = addToManifestFile(dir, { role: "builder", kind: "recording", file: "m.mp4", observed: "holds", line: "The walkthrough.", commit: "c", seen: "ACDE" });
    expect(rec.ok && rec.manifest.artifacts[0]).toMatchObject({ looked: false, observed: "not_viewed" });
  });

  it("says so when the recording never changes", () => {
    const dir = mkdtempSync(join(tmpdir(), "bsf-sheetstill-"));
    writeFileSync(join(dir, "s.mp4"), readFileSync(still));
    const r = run(["s.mp4"], { dir });
    expect(r.out).toContain("never changes visibly");
    expect(r.out).toContain("Frames: 1 shown from 8 taken");
  });

  it("makes a sheet by itself when a recording is stored, with receipts for the original and the stored copy", () => {
    const root = mkdtempSync(join(tmpdir(), "bsf-sheetauto-"));
    const dir = join(root, "media");
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "m.mp4"), readFileSync(moving));
    const original = sha256File(join(dir, "m.mp4"));
    const r = processRecordings(dir, { rawDir: join(root, "raw") });
    const item = r.items[0]!;
    expect(item.sheet).toBe(join("recordings", "m.pr.sheet.png"));
    expect(existsSync(join(dir, item.sheet!))).toBe(true);
    expect(item.looks!.map((l) => l.sha256)).toContain(original);
    expect(item.looks!.map((l) => l.sha256)).toContain(sha256File(join(dir, item.file)));
    expect(JSON.stringify(item.looks)).not.toContain("ACDE");
  });
});
