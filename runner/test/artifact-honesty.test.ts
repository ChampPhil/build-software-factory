import { describe, expect, it } from "vitest";
import { deflateSync } from "node:zlib";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { addToManifestFile } from "../src/commands/evidence-command.js";
import {
  blankProblem,
  evidenceCurrency,
  frozenProblem,
  parseFreezedetect,
  pngUniformity,
  captionProblem,
  emptyTailProblem,
  pngEmptyTail,
} from "../src/lib/artifact-honesty.js";

/** What ffmpeg prints for one freeze. */
const freeze = (start: number, dur: number): string =>
  `[freezedetect @ 0x1] lavfi.freezedetect.freeze_start: ${start}\n` +
  `[freezedetect @ 0x1] lavfi.freezedetect.freeze_duration: ${dur}\n` +
  `[freezedetect @ 0x1] lavfi.freezedetect.freeze_end: ${start + dur}\n`;

function png(w: number, h: number, pixel: (x: number, y: number) => [number, number, number]): Buffer {
  const rows: Buffer[] = [];
  for (let y = 0; y < h; y++) {
    const row = Buffer.alloc(1 + w * 3);
    for (let x = 0; x < w; x++) row.set(pixel(x, y), 1 + x * 3);
    rows.push(row);
  }
  const chunk = (type: string, data: Buffer): Buffer => {
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length);
    return Buffer.concat([len, Buffer.from(type, "latin1"), data, Buffer.alloc(4)]); // crc unchecked
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0);
  ihdr.writeUInt32BE(h, 4);
  ihdr[8] = 8;
  ihdr[9] = 2;
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", ihdr),
    chunk("IDAT", deflateSync(Buffer.concat(rows))),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

describe("frozen recordings", () => {
  it("flags the PR #123 video: 104.9 s, six freezes, 91% frozen", () => {
    const log = [[24.5, 3.8], [30, 16.7], [50, 61.7], [112, 2.6], [120, 8.9], [130, 2.0]].map(([s, d]) => freeze(s!, d!)).join("");
    const r = parseFreezedetect(log, 104.9);
    expect(r.stretches).toHaveLength(6);
    expect(r.frozenSeconds).toBeCloseTo(95.7, 1);
    expect(r.longestSeconds).toBeCloseTo(61.7, 1);
    expect(Math.round(r.frozenFraction * 100)).toBe(91);
    const why = frozenProblem("files-change.pr.mp4", r);
    expect(why).toContain("mostly one still frame (91% frozen, longest 61.7 s)");
    expect(why).toContain("re-record the journey only, or trim the dead time");
  });

  it("passes a recording with a 1 s freeze (below ffmpeg's report floor) and one with a short one", () => {
    expect(frozenProblem("a.mp4", parseFreezedetect("", 60))).toBeNull();
    expect(frozenProblem("a.mp4", parseFreezedetect(freeze(10, 2.5), 60))).toBeNull();
    expect(parseFreezedetect(freeze(10, 1), 60).frozenFraction).toBeCloseTo(1 / 60);
    expect(frozenProblem("a.mp4", parseFreezedetect(freeze(10, 1), 60))).toBeNull();
  });

  it("flags one long stretch even when the fraction is low", () => {
    const why = frozenProblem("a.mp4", parseFreezedetect(freeze(5, 12), 120));
    expect(why).toContain("12.0 s");
  });

  it("treats a freeze still running at the end as lasting to the end", () => {
    const r = parseFreezedetect("lavfi.freezedetect.freeze_start: 20\n", 100);
    expect(r.longestSeconds).toBe(80);
    expect(frozenProblem("a.mp4", r)).not.toBeNull();
  });
});

describe("blank screenshots", () => {
  it("flags a single-colour image", () => {
    const px = pngUniformity(png(40, 30, () => [255, 255, 255]))!;
    expect(px.dominantFraction).toBe(1);
    expect(blankProblem("shot.png", px)).toContain("single colour");
  });

  it("flags an image that is more than 99% one colour", () => {
    const px = pngUniformity(png(100, 100, (x, y) => (x === 0 && y < 50 ? [0, 0, 0] : [255, 255, 255])))!;
    expect(px.dominantFraction).toBeCloseTo(0.995);
    expect(blankProblem("shot.png", px)).toContain("blank (99.5% one colour)");
  });

  it("passes an image that shows something", () => {
    const px = pngUniformity(png(100, 100, (x) => (x < 80 ? [255, 255, 255] : [20, 40, 200])))!;
    expect(blankProblem("shot.png", px)).toBeNull();
  });

  it("does not judge what it cannot read", () => {
    expect(pngUniformity(Buffer.from("not a png at all, just text of some length........"))).toBeNull();
  });
});

describe("evidence currency", () => {
  it("labels evidence by whether the code changed since", () => {
    expect(evidenceCurrency("abc1234", "abc1234ffff")).toBe("taken at the final code");
    expect(evidenceCurrency("abc1234", "def5678")).toBe("taken earlier; the code changed since");
    expect(evidenceCurrency(undefined, "def5678")).toBeNull();
  });
});

describe("a screenshot that is mostly empty space", () => {
  // The waitlist page on PR #144: a phone-size window, a page about 40% tall, the rest the page's own background.
  const page = (h: number, contentRows: number): Buffer => png(390, h, (_x, y) => (y < contentRows ? [(y * 7) % 256, 40, 120] : [247, 244, 236]));

  it("is flagged when the bottom is flat, and the words say what to do about it", () => {
    const tail = pngEmptyTail(page(844, 340))!;
    expect(tail.emptyFraction).toBeCloseTo(0.597, 2);
    const why = emptyTailProblem("a.png", tail)!;
    expect(why).toContain("the bottom 60% of the screenshot is empty space");
    expect(why).toContain("fault in the change");
    expect(why).toContain("a window that fits the page");
  });

  it("is not flagged when the page fills the picture, or when the picture is small", () => {
    expect(emptyTailProblem("a.png", pngEmptyTail(page(844, 700))!)).toBeNull();
    expect(emptyTailProblem("a.png", pngEmptyTail(page(200, 40))!)).toBeNull();
  });

  it("is not flagged when the flat colour is only part of the last row", () => {
    const buf = png(390, 600, (x, y) => (y < 100 || x === 0 ? [10, 20, 30] : [247, 244, 236]));
    expect(pngEmptyTail(buf)!.emptyFraction).toBe(0);
  });
});

describe("a caption", () => {
  it("is refused when it names something from inside the program", () => {
    expect(captionProblem("Waitlist page state mobile_390_waitlist renders in the layout.")).toContain("mobile_390_waitlist");
  });

  it("is fine in everyday words, and with a setting name in capitals", () => {
    expect(captionProblem("The waitlist page on a phone shows a heading, an email box and a button.")).toBeNull();
    expect(captionProblem("With CUSTOMER_WORKSPACE_WAITLIST_ENABLED on, the visitor sees the waitlist.")).toBeNull();
  });
});

describe("bsf evidence add refuses what a reviewer should never have to look at", () => {
  const base = { role: "builder", kind: "screenshot", observed: "holds", commit: "c1", id: "a" };
  const dirWith = (file: string, bytes: Buffer): string => {
    const dir = mkdtempSync(join(tmpdir(), "bsf-evidence-"));
    writeFileSync(join(dir, file), bytes);
    return dir;
  };

  it("refuses a caption in the program's own names", () => {
    const dir = dirWith("a.png", png(390, 844, (_x, y) => [y % 256, 3, 9]));
    const r = addToManifestFile(dir, { ...base, file: "a.png", line: "Waitlist page state mobile_390_waitlist renders in the layout." });
    expect(r).toMatchObject({ ok: false });
    expect(r.ok ? "" : r.error).toContain("mobile_390_waitlist");
  });

  it("refuses a phone screenshot that is mostly empty, and takes the same page when it fills the window", () => {
    const empty = dirWith("a.png", png(390, 844, (_x, y) => (y < 340 ? [(y * 7) % 256, 40, 120] : [247, 244, 236])));
    const refused = addToManifestFile(empty, { ...base, file: "a.png", line: "The waitlist page on a phone." });
    expect(refused.ok ? "" : refused.error).toContain("empty space");
    const full = dirWith("a.png", png(390, 844, (_x, y) => [(y * 7) % 256, 40, 120]));
    expect(addToManifestFile(full, { ...base, file: "a.png", line: "The waitlist page on a phone." }).ok).toBe(true);
  });
});
