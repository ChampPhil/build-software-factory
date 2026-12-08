import { describe, it, expect } from "vitest";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { validate } from "../src/lib/schema.js";
import { FactoryStore } from "../src/lib/store.js";
import {
  applyOverrides, bigChange, checkSurfaces, freshnessLine, isCatchAll, loadContext, refreshDue, renderContext, topDirs,
  type DraftSurface, type Picture,
} from "../src/lib/picture.js";
import { surfaceGuidance, writePicture } from "../src/commands/picture-command.js";
import { fakeDataGitHub } from "./helpers/fake-data-github.js";

const NOW = "2026-12-07T08:00:00Z";

function repo(files: Record<string, string>): string {
  const root = mkdtempSync(join(tmpdir(), "bsf-pic-"));
  for (const [p, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, p)), { recursive: true });
    writeFileSync(join(root, p), text);
  }
  return root;
}

const api: DraftSurface = {
  kind: "api_only",
  name: "backend",
  paths: ["backend/**"],
  start: "uvicorn backend.main:app",
  sizes: null,
  evidence: "backend/main.py creates a FastAPI app; routes live in backend/routers/",
  proof: { started: true, command: "uvicorn backend.main:app" },
};
const FILES = ["backend/main.py", "backend/routers/a.py", "web/app/page.tsx", "requirements.txt"];

const picture = (over: Partial<Picture> = {}): Picture => ({
  schema: "picture/1",
  built_at: "2026-12-01T08:00:00Z",
  commit: "abc1234567",
  top_dirs: ["backend", "web"],
  surfaces: [],
  ...over,
});

describe("what keeps a surface", () => {
  it("rejects a path that covers the whole repo, however it is spelled", () => {
    for (const g of ["**", "*", "**/*", "./**", ".", "", "/", "**/*.*"]) expect(isCatchAll(g), g).toBe(true);
    for (const g of ["backend/**", "web/app/**", "src/main.ts", "**/*.tsx"]) expect(isCatchAll(g), g).toBe(false);
  });

  it("keeps a surface that cites evidence, covers real files and was started", () => {
    const { kept, rejected } = checkSurfaces([api], FILES);
    expect(rejected).toEqual([]);
    expect(kept[0]!.evidence).toContain("FastAPI");
  });

  it("reports, and does not keep, a surface that fails any proof", () => {
    const draft: DraftSurface[] = [
      { ...api, name: "no-evidence", evidence: "  " },
      { ...api, name: "everything", paths: ["**"] },
      { ...api, name: "nowhere", paths: ["ghost/**"] },
      { ...api, name: "never-started", proof: { started: false, command: "x" } },
      { ...api, name: "no-command", proof: { started: true } },
    ];
    const { kept, rejected } = checkSurfaces(draft, FILES);
    expect(kept).toEqual([]);
    expect(rejected.map((r) => r.name)).toEqual(["no-evidence", "everything", "nowhere", "never-started", "no-command"]);
    expect(rejected[1]!.why).toContain("whole repo");
  });

  it("keeps a document surface and an API surface side by side: a PDF library does not hide the API", () => {
    const doc: DraftSurface = { ...api, kind: "generated_document", name: "packet", paths: ["backend/packet.py"], start: "python backend/packet.py", proof: { started: true, command: "python backend/packet.py" }, evidence: "backend/packet.py writes the printable packet with reportlab" };
    const { kept } = checkSurfaces([api, doc], [...FILES, "backend/packet.py"]);
    expect(kept.map((s) => s.kind).sort()).toEqual(["api_only", "generated_document"]);
  });

  it("the stored shape accepts a kept surface and refuses one with no proof", () => {
    const { kept } = checkSurfaces([api], FILES);
    expect(validate("picture", picture({ surfaces: kept })).ok).toBe(true);
    const bad = picture({ surfaces: [{ ...kept[0]!, proof: { started: false } } as never] });
    expect(validate("picture", bad).ok).toBe(false);
  });
});

describe("when a rebuild is due", () => {
  const base = { now: NOW, refreshDays: 4, head: "def", change: null };
  it("builds when there is no picture", () => {
    expect(refreshDue({ ...base, picture: null }).due).toBe(true);
  });
  it("does nothing on a quiet repo, however old", () => {
    expect(refreshDue({ ...base, picture: picture({ built_at: "2026-11-01T00:00:00Z", commit: "def" }) })).toMatchObject({ due: false });
  });
  it("waits until the picture is refresh_days old", () => {
    expect(refreshDue({ ...base, picture: picture({ built_at: "2026-12-05T08:00:00Z" }) }).due).toBe(false);
    expect(refreshDue({ ...base, picture: picture({ built_at: "2026-12-03T08:00:00Z" }) }).due).toBe(true);
  });
  it("runs early for a new top-level folder, or many files moved", () => {
    const p = picture({ built_at: "2026-12-06T08:00:00Z" });
    const a = refreshDue({ ...base, picture: p, change: { topDirs: ["backend", "web", "mobile"], moved: 0, commits: 3 } });
    expect(a).toMatchObject({ due: true, since: "abc1234567" });
    expect(a.reason).toContain("mobile");
    expect(refreshDue({ ...base, picture: p, change: { topDirs: ["backend", "web"], moved: 40, commits: 3 } }).due).toBe(true);
    expect(bigChange(p, { topDirs: ["backend", "web"], moved: 3, commits: 9 })).toBeNull();
  });
  it("is forced on request", () => {
    expect(refreshDue({ ...base, picture: picture({ commit: "def" }), force: true }).due).toBe(true);
  });
  it("lists top-level folders only", () => {
    expect(topDirs(["a/b/c.ts", "a/d.ts", "e.md", "z/y"])).toEqual(["a", "z"]);
  });
});

describe("the one loader", () => {
  const store = (files: Record<string, string>) => ({ data: async (p: string) => files[p] ?? null });

  it("with no picture, falls back to what the owners wrote, and says there is no picture", async () => {
    const root = repo({ ".factory/definition/context/feature-map.md": "Owner map" });
    const { diskRepo } = await import("../src/lib/picture.js");
    const ctx = await loadContext({ ...store({}), repo: diskRepo(root) }, NOW);
    expect(ctx.picture).toBeNull();
    expect(ctx.notes["feature-map"]).toBe("Owner map");
    expect(ctx.freshness).toContain("No picture");
  });

  it("shows the agent's notes with the owners' corrections on top, and its age", async () => {
    const root = repo({
      ".factory/definition/context/feature-map.md": "The reports page is retired.",
      ".factory/definition/capture-profile.json": JSON.stringify({ schema: "capture-profile/1", surfaces: [{ ...api, name: "backend", start: "make api" }] }),
    });
    const { diskRepo } = await import("../src/lib/picture.js");
    const kept = checkSurfaces([api, { ...api, name: "web", kind: "web_page", paths: ["web/**"], evidence: "web/app/page.tsx is a Next.js page" }], FILES).kept;
    const ctx = await loadContext(
      {
        data: store({
          "context/picture.json": JSON.stringify(picture({ surfaces: kept })),
          "context/feature-map.md": "Reports page, export button.",
        }).data,
        repo: diskRepo(root),
      },
      NOW,
    );
    expect(ctx.ageDays).toBe(6);
    expect(ctx.freshness).toContain("6 days ago");
    expect(ctx.notes["feature-map"]).toContain("Reports page, export button.");
    expect(ctx.notes["feature-map"]).toContain("The reports page is retired.");
    // The owner's surface of the same name replaces the agent's; the other stays.
    expect(ctx.surfaces.map((s) => `${s.name}:${s.start}`).sort()).toEqual(["backend:make api", "web:null"].sort().map((x) => x.replace("null", "uvicorn backend.main:app")));
    const text = renderContext(ctx);
    expect(text).toContain("Evidence: web/app/page.tsx");
    expect(text.indexOf("6 days ago")).toBeLessThan(text.indexOf("## feature-map"));
  });

  it("treats a picture that does not read as no picture", async () => {
    const ctx = await loadContext({ data: async () => "{not json", repo: () => null }, NOW);
    expect(ctx.picture).toBeNull();
  });

  it("applies a person's surface over the agent's of the same name", () => {
    const a = [{ ...api }, { ...api, name: "web" }];
    expect(applyOverrides(a, [{ ...api, name: "web", start: "x" }]).map((s) => `${s.name}:${s.start}`)).toEqual(["backend:uvicorn backend.main:app", "web:x"]);
  });

  it("tells the reader how old it is", () => {
    expect(freshnessLine(picture({ built_at: NOW }), NOW)).toContain("today");
  });

  it("guidance lists each surface's evidence", async () => {
    const kept = checkSurfaces([api], FILES).kept;
    const ctx = await loadContext({ data: store({ "context/picture.json": JSON.stringify(picture({ surfaces: kept })) }).data, repo: () => null }, NOW);
    expect(surfaceGuidance(ctx)).toContain("Evidence: backend/main.py");
  });
});

describe("the schedule", () => {
  it("the daily review run refreshes the picture through the picture role, with its own budget", () => {
    const wf = readFileSync(join(__dirname, "../../templates/workflows/factory-review.yml"), "utf8");
    expect(wf).toContain('cron: "0 8 * * *"');
    expect(wf).toContain("bsf picture due");
    expect(wf).toContain("factory-role-picture.lock.yml");
    expect(wf).toMatch(/picture-budget:/);
    // The write runs in the role's post-steps, after the agent: no pull request.
    const role = readFileSync(join(__dirname, "../../templates/workflows/factory-role-picture.md"), "utf8");
    expect(role).toContain("bsf picture write --dir");
    expect(role).not.toMatch(/create-pull-request/);
  });
});

describe("storing the picture", () => {
  it("writes the picture and notes to the data ref, keeps only proven surfaces, and needs no pull request", async () => {
    const root = repo({ "backend/main.py": "app", "backend/routers/a.py": "r", "requirements.txt": "reportlab\nfastapi\n" });
    const dir = repo({
      "draft.json": JSON.stringify({
        surfaces: [api, { ...api, name: "catch-all", paths: ["**"] }],
        not_mapped: [{ what: "the nightly job", why: "it needs a cloud account" }],
      }),
      "feature-map.md": "## Backend\nFastAPI app.\n",
    });
    const gh = fakeDataGitHub();
    const store = new FactoryStore(gh.gh);
    const r = await writePicture({ store, root, dir, now: NOW });
    expect(r.picture.surfaces.map((s) => s.name)).toEqual(["backend"]);
    expect(r.rejected.map((x) => x.name)).toEqual(["catch-all"]);
    const stored = JSON.parse((await store.data.read("context/picture.json")) as string) as Picture;
    expect(stored.unproven?.[0]?.name).toBe("catch-all");
    expect(stored.not_mapped?.[0]?.what).toBe("the nightly job");
    expect(stored.parts).toEqual(["feature-map"]);
    expect(await store.data.read("context/feature-map.md")).toContain("FastAPI app.");
  });

  it("refuses to store when the agent wrote no draft", async () => {
    const gh = fakeDataGitHub();
    await expect(writePicture({ store: new FactoryStore(gh.gh), root: repo({ "a.txt": "x" }), dir: repo({}), now: NOW })).rejects.toThrow(/no draft/);
  });
});
