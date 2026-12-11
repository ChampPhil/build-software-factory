import { describe, expect, it, vi } from "vitest";

vi.mock("../src/lib/look.js", async (orig) => ({ ...(await orig<typeof import("../src/lib/look.js")>()), newCode: () => "ACDE" }));
import { mkdtempSync, readFileSync, writeFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { addToManifestFile } from "../src/commands/evidence-command.js";
import { lookCommand } from "../src/commands/look-command.js";
import { CODE_ALPHABET, CODE_LENGTH, encodePng, factLines, measure, recordLooks, pngToRgb, sha256File, stampBand, conflictsWith, type Rgb } from "../src/lib/look.js";
import { parseManifest } from "../src/lib/evidence-manifest.js";

function rgb(w: number, h: number, pixel: (x: number, y: number) => [number, number, number]): Rgb {
  const data = Buffer.alloc(w * h * 3);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) data.set(pixel(x, y), (y * w + x) * 3);
  return { width: w, height: h, data };
}
const busy = (w: number, h: number): Rgb => rgb(w, h, (x, y) => [(x * 5 + y * 3) % 256, (y * 7) % 256, 90]);

function setup(img: Rgb, name = "a.png"): string {
  const dir = mkdtempSync(join(tmpdir(), "bsf-look-"));
  writeFileSync(join(dir, name), encodePng(img));
  return dir;
}

/** Run `bsf look` and catch what it printed. */
function look(dir: string, file: string): { code: number; out: string } {
  let out = "";
  const w = process.stdout.write.bind(process.stdout);
  process.stdout.write = ((s: string) => ((out += s), true));
  try {
    return { code: lookCommand([file], { dir }), out };
  } finally {
    process.stdout.write = w;
  }
}

const base = { role: "builder", kind: "screenshot", file: "a.png", observed: "holds", line: "The page.", commit: "c" };

describe("the stamped band", () => {
  it("is added below the picture: taller result, original pixels unchanged", () => {
    const img = busy(300, 200);
    const out = stampBand(img, "ACDE");
    expect(out.width).toBe(300);
    expect(out.height).toBeGreaterThan(200);
    expect(out.data.subarray(0, 300 * 200 * 3).equals(img.data)).toBe(true);
    // the band has bright text pixels on black
    const band = out.data.subarray(300 * 200 * 3);
    expect(band.some((b) => b === 255)).toBe(true);
  });
  it("makes codes from the unambiguous alphabet", async () => {
    const { newCode } = await vi.importActual<typeof import("../src/lib/look.js")>("../src/lib/look.js");
    for (let i = 0; i < 50; i++) {
      const c = newCode();
      expect(c).toHaveLength(CODE_LENGTH);
      for (const ch of c) expect(CODE_ALPHABET).toContain(ch);
    }
    expect(CODE_ALPHABET).not.toMatch(/[01OI]/);
  });
});

describe("bsf look", () => {
  it("writes a viewing copy, prints measurements without the code, and keeps a receipt with no code in it", () => {
    const dir = setup(busy(300, 200));
    const r = look(dir, "a.png");
    expect(r.code).toBe(0);
    expect(r.out).toContain("Viewing copy:");
    expect(r.out).toContain("Size: 300 by 200 pixels.");
    const copy = join(dir, "looks", "a.look.png");
    expect(existsSync(copy)).toBe(true);
    const shown = pngToRgb(readFileSync(copy))!;
    expect(shown.height).toBeGreaterThan(200);
    const text = readFileSync(join(dir, "evidence", "manifest.json"), "utf8");
    const m = parseManifest(text);
    expect(m.ok && m.manifest.looks).toHaveLength(1);
    expect(text).toContain(sha256File(join(dir, "a.png")));
    expect(text).not.toMatch(/"code"\s*:/);
    // the real flow: read the code off the copy (known here), record with it
    expect(addToManifestFile(dir, { ...base, seen: "ACDE" }).ok && true).toBe(true);
    const kept = parseManifest(readFileSync(join(dir, "evidence", "manifest.json"), "utf8"));
    expect(kept.ok && kept.manifest.artifacts[0]).toMatchObject({ looked: true, observed: "holds" });
  });

  it("measures an empty bottom and a flat strip at the right edge", () => {
    const strip = measure(rgb(400, 400, (x, y) => (x > 370 ? [240, 230, 200] : [(x * 9) % 256, (y * 5) % 256, 40])));
    expect(strip.strips.map((s) => [s.side, s.pixels])).toEqual([["right", 29]]);
    const f = measure(rgb(400, 400, (_x, y) => (y > 200 ? [250, 247, 240] : [(y * 5) % 256, (y * 9) % 256, 40])));
    expect(f.emptyBottom).toBeCloseTo(0.5, 1);
    expect(factLines(f).join("\n")).toMatch(/bottom 50%/);
    expect(conflictsWith("holds", f).join(" ")).toContain("bottom");
    expect(conflictsWith("does_not_hold", f)).toEqual([]);
  });
});

describe("recording a picture with --seen", () => {
  it("accepts the right code for this exact file and marks it looked", () => {
    const dir = setup(busy(300, 200));
    recordLooks(dir, [sha256File(join(dir, "a.png"))], "ACDE", "2026-12-11T00:00:00Z");
    const r = addToManifestFile(dir, { ...base, seen: "acde" });
    expect(r.ok && r.manifest.artifacts[0]).toMatchObject({ observed: "holds", looked: true, looked_at: "2026-12-11T00:00:00Z" });
  });

  it("forces not_viewed, and says why, with no look, no code or a wrong code", async () => {
    const dir = setup(busy(300, 200));
    const none = addToManifestFile(dir, base);
    expect(none.ok && none.manifest.artifacts[0]).toMatchObject({ observed: "not_viewed", looked: false });
    expect(none.ok && none.notes.join(" ")).toContain("bsf look a.png");
    recordLooks(dir, [sha256File(join(dir, "a.png"))], "ACDE", "t");
    const missing = addToManifestFile(dir, base);
    expect(missing.ok && missing.manifest.artifacts[0]).toMatchObject({ observed: "not_viewed", looked: false });
    const wrong = addToManifestFile(dir, { ...base, seen: "ZZZZ" });
    expect(wrong.ok && wrong.manifest.artifacts[0]).toMatchObject({ observed: "not_viewed", looked: false });
    expect(wrong.ok && wrong.notes.join(" ")).toContain("does not match");
  });

  it("needs a new look when the picture is taken again", () => {
    const dir = setup(busy(300, 200));
    recordLooks(dir, [sha256File(join(dir, "a.png"))], "ACDE", "t");
    writeFileSync(join(dir, "a.png"), encodePng(busy(300, 201)));
    const r = addToManifestFile(dir, { ...base, seen: "ACDE" });
    expect(r.ok && r.manifest.artifacts[0]).toMatchObject({ observed: "not_viewed", looked: false });
  });

  it("prints a reminder, and does not refuse, when the facts conflict with holds", async () => {
    const dir = setup(rgb(400, 400, (x, y) => (y > 170 ? [250, 247, 240] : [(x * 9) % 256, (y * 5) % 256, 40])));
    recordLooks(dir, [sha256File(join(dir, "a.png"))], "ACDE", "t");
    const r = addToManifestFile(dir, { ...base, seen: "ACDE", observed: "holds" });
    // a 57%-empty picture is refused by the old rule, so use one just under it
    expect(r.ok).toBe(false);
    const dir2 = setup(rgb(400, 400, (x, y) => (y > 290 ? [250, 247, 240] : [(x * 9) % 256, (y * 5) % 256, 40])));
    recordLooks(dir2, [sha256File(join(dir2, "a.png"))], "ACDE", "t");
    const ok = addToManifestFile(dir2, { ...base, seen: "ACDE", observed: "holds" });
    expect(ok.ok && ok.notes.join(" ")).toContain("bottom");
    expect(ok.ok && ok.manifest.artifacts[0]!.observed).toBe("holds");
  });

  it("still loads an older manifest with no looks and no looked field", () => {
    const old = { schema: "evidence-manifest/1", artifacts: [{ id: "x", kind: "log", file: "x.log", commit: "", check: null, observed: "informational", route: null, viewport: null, line: "x", role: "builder" }] };
    expect(parseManifest(JSON.stringify(old)).ok).toBe(true);
  });
});
