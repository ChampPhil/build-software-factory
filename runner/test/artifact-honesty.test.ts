import { describe, expect, it } from "vitest";
import { deflateSync } from "node:zlib";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { addToManifestFile } from "../src/commands/evidence-command.js";
import {
  evidenceCurrency,
  frozenProblem,
  parseFreezedetect,
  captionProblem,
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

describe("evidence currency", () => {
  it("labels evidence by whether the code changed since", () => {
    expect(evidenceCurrency("abc1234", "abc1234ffff")).toBe("taken at the final code");
    expect(evidenceCurrency("abc1234", "def5678")).toBe("taken earlier; the code changed since");
    expect(evidenceCurrency(undefined, "def5678")).toBeNull();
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
});
