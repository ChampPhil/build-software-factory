import { describe, it, expect, vi } from "vitest";
import { validate } from "../src/lib/schema.js";
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  addArtifact, captionContradicts, emptyManifest, everyProof, fromIndex, mergeManifests, noteFor, parseManifest, resolveRef,
  type EvidenceArtifact,
} from "../src/lib/evidence-manifest.js";
import { addToManifestFile } from "../src/commands/evidence-command.js";
import { recordLooks, sha256File } from "../src/lib/look.js";
import { briefProblems, type BriefFacts } from "../src/commands/brief.js";
import { renderBlock, type PrReport, type StoredReport } from "../src/commands/pr-report.js";

const media: { path: string }[] = [];
const data = new Map<string, string>();
vi.mock("../src/lib/store.js", async (orig) => {
  const real = await orig<typeof import("../src/lib/store.js")>();
  class FactoryStore {
    constructor(_gh: unknown, private readonly ref?: string) {}
    data = {
      commitWithRetry: async (build: () => Promise<{ path: string }[]>) => { media.push(...(await build())); return "mediasha"; },
      readJson: async (p: string): Promise<unknown> => (data.has(p) ? (JSON.parse(data.get(p)!) as unknown) : null),
    };
    async put(changes: { path: string; content: string }[]) { for (const c of changes) data.set(c.path, c.content); return "sha"; }
  }
  return { ...real, FactoryStore };
});
const { storeReport } = await import("../src/commands/pr-report.js");


const art = (over: Partial<EvidenceArtifact> = {}): EvidenceArtifact => ({
  id: "home-390", kind: "screenshot", file: "home-390.png", commit: "abc", check: "The page fits a phone", observed: "holds",
  route: "/", viewport: "390x844", line: "The home page at 390 wide shows the form with no horizontal scroll.", role: "verifier", ...over,
});

describe("the evidence manifest module", () => {
  it("parses a valid manifest and refuses a wrong shape, a bad enum and a repeated id", () => {
    const good = addArtifact(emptyManifest(), art());
    expect(parseManifest(JSON.stringify(good)).ok).toBe(true);
    expect(parseManifest("{not json").ok).toBe(false);
    expect(parseManifest(JSON.stringify({ ...good, schema: "evidence-manifest/2" })).ok).toBe(false);
    expect(parseManifest(JSON.stringify({ ...good, artifacts: [{ ...art(), observed: "looks_fine" }] })).ok).toBe(false);
    const twice = parseManifest(JSON.stringify({ ...good, artifacts: [art(), art({ line: "again" })] }));
    expect(twice.ok).toBe(false);
  });

  it("addArtifact appends, and replaces the entry with the same role and id", () => {
    let m = addArtifact(emptyManifest(), art());
    m = addArtifact(m, art({ id: "other", file: "other.png" }));
    m = addArtifact(m, art({ observed: "does_not_hold" }));
    expect(m.artifacts.map((a) => a.id)).toEqual(["other", "home-390"]);
    expect(m.artifacts[1]!.observed).toBe("does_not_hold");
    // The same id from the other role is a different artifact.
    expect(addArtifact(m, art({ role: "builder" })).artifacts).toHaveLength(3);
  });

  it("derives a manifest from the old index, so an @verifier/file ref keeps resolving", () => {
    const m = fromIndex(
      [
        { ref: "@verifier/home.png", role: "verifier", caption: "The home page", path: "evidence/verifier/home.png", kind: "image" },
        { ref: "@builder/run.webm", role: "builder", caption: "The journey", path: null, kind: "video" },
        { ref: "@verifier/api.json", role: "verifier", caption: "The response", path: null, kind: "text" },
      ],
      { commit: { verifier: "deadbeef" } },
    );
    expect(parseManifest(JSON.stringify(m)).ok).toBe(true);
    expect(m.artifacts.map((a) => [a.role, a.kind, a.observed])).toEqual([["verifier", "screenshot", "informational"], ["builder", "recording", "informational"], ["verifier", "query_result", "informational"]]);
    expect(resolveRef(m, "@verifier/home.png")?.line).toBe("The home page");
    expect(resolveRef(m, "@verifier/home.png")?.commit).toBe("deadbeef");
    expect(resolveRef(m, "@builder/home.png")).toBeNull();
  });

  it("resolves by id or file, scoped to the role, and returns null for an unknown id", () => {
    const m = mergeManifests([
      addArtifact(emptyManifest(), art({ id: "a", file: "shots/a.png" })),
      addArtifact(emptyManifest(), art({ id: "a", file: "mine.png", role: "builder" })),
    ]);
    expect(resolveRef(m, "@verifier/a")?.file).toBe("shots/a.png");
    expect(resolveRef(m, "@builder/a")?.file).toBe("mine.png");
    expect(resolveRef(m, "@verifier/shots/a.png")?.id).toBe("a");
    expect(resolveRef(m, "@verifier/nope")).toBeNull();
  });

  it("flags a caption that claims success for an artifact recorded as not holding, and only that", () => {
    const bad = art({ observed: "does_not_hold", line: "The submit button is cut off at 390 wide." });
    expect(captionContradicts(bad, "The form works at phone width.")).toBe(true);
    expect(captionContradicts(bad, "The submit button is cut off; this is the failing case.")).toBe(false);
    expect(captionContradicts(art(), "The form works at phone width.")).toBe(false);
    expect(noteFor(bad, "The form works at phone width.").join(" ")).toMatch(/Check this/);
    expect(noteFor(art({ observed: "not_viewed" }), "x").join(" ")).toMatch(/did not view/);
    // The author's line is not repeated when the caption already says it.
    expect(noteFor(art(), art().line)).toEqual([]);
  });
});

describe("bsf evidence add", () => {
  const dir = () => {
    const d = mkdtempSync(join(tmpdir(), "bsf-ev-"));
    writeFileSync(join(d, "home.png"), "x");
    return d;
  };
  const base = { role: "verifier", kind: "screenshot", file: "home.png", observed: "holds", line: "The page fits.", commit: "abc" };

  it("appends to evidence/manifest.json, one command per artifact", () => {
    const d = dir();
    // A picture counts as looked at only with the code `bsf look` stamped for this exact file.
    recordLooks(d, [sha256File(join(d, "home.png"))], "ACDE", "2026-12-11T00:00:00Z");
    expect(addToManifestFile(d, { ...base, check: "fits a phone", viewport: "390x844", seen: "ACDE" }).ok).toBe(true);
    writeFileSync(join(d, "list.log"), "x");
    const r = addToManifestFile(d, { ...base, kind: "log", file: "list.log", id: "list", observed: "not_viewed", line: "Raw output, not read." });
    expect(r.ok).toBe(true);
    const parsed = parseManifest(readFileSync(join(d, "evidence", "manifest.json"), "utf8"));
    expect(parsed.ok && parsed.manifest.artifacts.map((a) => [a.id, a.check, a.viewport, a.observed])).toEqual([["home.png", "fits a phone", "390x844", "holds"], ["list", null, null, "not_viewed"]]);
  });

  it("refuses a missing line, an unknown observed value, a missing file and a path outside the directory", () => {
    const d = dir();
    expect(addToManifestFile(d, { ...base, line: undefined })).toMatchObject({ ok: false });
    expect(addToManifestFile(d, { ...base, observed: "looks fine" })).toMatchObject({ ok: false });
    expect(addToManifestFile(d, { ...base, file: "gone.png" })).toMatchObject({ ok: false });
    expect(addToManifestFile(d, { ...base, file: "../outside.png" })).toMatchObject({ ok: false });
    expect(existsSync(join(d, "evidence", "manifest.json"))).toBe(false);
  });
});

describe("storing, briefing and rendering with a manifest", () => {
  it("storeReport keeps the role's manifest and uploads artifacts the report does not show", async () => {
    const d = mkdtempSync(join(tmpdir(), "bsf-ev-store-"));
    writeFileSync(join(d, "a.png"), Buffer.from([0x89, 0x50, 0x4e, 0x47]));
    writeFileSync(join(d, "b.log"), "output");
    writeFileSync(join(d, "report.json"), JSON.stringify({ schema: "pr-report/2", summary: ["One."], blocks: [{ type: "file", file: "a.png", caption: "a" }] }));
    expect(addToManifestFile(d, { role: "verifier", kind: "screenshot", file: "a.png", observed: "holds", line: "A.", commit: "c" }).ok).toBe(true);
    expect(addToManifestFile(d, { role: "verifier", kind: "log", file: "b.log", observed: "informational", line: "B.", commit: "c" }).ok).toBe(true);
    const r = await storeReport({ gh: { repo: "o/r" } as never, dir: d, role: "verifier", workItem: "wi_M", attempt: 1, now: "2026-12-06T00:00:00Z" });
    expect(r!.manifest!.artifacts.map((a) => a.id)).toEqual(["a.png", "b.log"]);
    expect(media.map((m) => m.path)).toContain("reports/2026-12-06/wi_M/verifier-1/b.log");
    expect(JSON.parse(data.get("reports/wi_M/verifier.json")!).manifest.artifacts).toHaveLength(2);
  });

  it("stores the merged manifest at reports/<work_item>/manifest.json, with media_prefix while one role holds the files", async () => {
    const mk = (role: "verifier" | "builder", file: string) => {
      const d = mkdtempSync(join(tmpdir(), "bsf-ev-loc-"));
      writeFileSync(join(d, file), "output");
      writeFileSync(join(d, "report.json"), JSON.stringify({ schema: "pr-report/2", summary: ["One."], blocks: [] }));
      expect(addToManifestFile(d, { role, kind: "log", file, observed: "informational", line: "L.", commit: "c" }).ok).toBe(true);
      return d;
    };
    await storeReport({ gh: { repo: "o/r" } as never, dir: mk("verifier", "v.log"), role: "verifier", workItem: "wi_L", attempt: 1, now: "2026-12-06T00:00:00Z" });
    let doc = JSON.parse(data.get("reports/wi_L/manifest.json")!);
    expect(doc.schema).toBe("evidence-manifest/1");
    expect(doc.media_prefix).toBe("reports/2026-12-06/wi_L/verifier-1");
    expect(doc.artifacts.map((a: { id: string }) => a.id)).toEqual(["v.log"]);
    // A second role: both are listed, and no single prefix is claimed, so each role's stored prefix applies.
    await storeReport({ gh: { repo: "o/r" } as never, dir: mk("builder", "b.log"), role: "builder", workItem: "wi_L", attempt: 1, now: "2026-12-06T00:00:00Z" });
    doc = JSON.parse(data.get("reports/wi_L/manifest.json")!);
    expect(doc.media_prefix).toBeUndefined();
    expect(doc.artifacts.map((a: { id: string }) => a.id).sort()).toEqual(["b.log", "v.log"]);
    expect(parseManifest(JSON.stringify(doc)).ok).toBe(true);
  });

  const report = (file: string, caption: string): PrReport => ({
    schema: "pr-report/2", summary: ["s"], blocks: [{ type: "file", file, caption }],
  });
  const facts = (manifest = mergeManifests([addArtifact(emptyManifest(), art())])): BriefFacts => ({
    changed: [], acceptance: [], evidence: [], manifest, ui: false,
  });
  const read = () => null;

  it("brief-check rejects an id that is not in the manifest, and accepts one that is", () => {
    const caption = "The home page at a phone's width, with the form fitting in the frame.";
    const bad = briefProblems(report("@verifier/made-up", caption), read, facts());
    expect(bad.join("\n")).toContain("@verifier/made-up, which is not one of the pictures");
    const ok = briefProblems(report("@verifier/home-390", caption), read, facts());
    expect(ok.join("\n")).not.toContain("which is not one of the pictures");
    // The old ref (the file name) keeps working.
    expect(briefProblems(report("@verifier/home-390.png", caption), read, facts()).join("\n")).not.toContain("which is not one of the pictures");
  });

  const stored = (manifest: StoredReport["manifest"]): StoredReport => ({
    role: "verifier", attempt: 1, report: report("home-390.png", "x"), media_commit: "m", media_prefix: "reports/p", inline: {}, problems: [], stored_at: "t",
    ...(manifest === undefined ? {} : { manifest }),
  });

  it("prints the author's factual line next to the briefer's caption, and flags a contradiction", () => {
    const m = addArtifact(emptyManifest(), art({ observed: "does_not_hold", line: "The submit button is cut off at 390 wide." }));
    const v = stored(m);
    const out = renderBlock("o/r", v, { type: "file", file: "@verifier/home-390", caption: "The form works at phone width." }, [v]);
    expect(out).toContain("reports/p/home-390.png");
    expect(out).toContain("Verifier's note: The submit button is cut off at 390 wide.");
    expect(out).toContain("Check this");
    const fine = renderBlock("o/r", stored(addArtifact(emptyManifest(), art())), { type: "file", file: "@verifier/home-390", caption: "The form fits." }, [stored(addArtifact(emptyManifest(), art()))]);
    expect(fine).not.toContain("Check this");
  });

  it("renders a ref to a role with no manifest exactly as before", () => {
    const v = stored(undefined);
    const out = renderBlock("o/r", v, { type: "file", file: "@verifier/home.png", caption: "Home" }, [v]);
    expect(out).toContain("![Home]");
    expect(out).not.toContain("note:");
  });
});

describe("one record of proof (fix 2)", () => {
  it("lists every file the report shows, the recordings the runner attached included, after what the agent added", () => {
    const agent = { schema: "evidence-manifest/1" as const, artifacts: [{ id: "home", kind: "screenshot" as const, file: "home.png", commit: "c1", check: "The list shows", observed: "holds" as const, route: "/", viewport: null, line: "The list", role: "verifier" as const }] };
    const shown = [
      { file: "recordings/run.mp4", caption: "Screen recording of the running app (run)", poster: "recordings/run.gif" },
      { file: "home.png", caption: "The list" },
      { file: "api.json", caption: "FAIL: the API let a fourth item in" },
    ];
    const m = everyProof(agent, shown, "verifier", "c1");
    expect(m.artifacts.map((a) => a.file)).toEqual(["recordings/run.mp4", "api.json", "home.png"]);
    expect(m.artifacts[0]).toMatchObject({ kind: "recording", poster: "recordings/run.gif", observed: "informational", role: "verifier" });
    expect(m.artifacts[1]).toMatchObject({ kind: "query_result", observed: "does_not_hold" });
    expect(validate("evidence-manifest", m).ok).toBe(true);
  });
});
