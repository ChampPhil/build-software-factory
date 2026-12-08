import { describe, it, expect, vi } from "vitest";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { validate } from "../src/lib/schema.js";
import { missingCaptures, touchedSurfaces } from "../src/lib/acceptance.js";
import { FactoryStore } from "../src/lib/store.js";
import {
  applyOverrides, bigChange, checkSurfaces, chooseDataReader, snapshotPaths, snapshotReader, freshnessLine, isCatchAll, loadContext, refreshDue, renderContext, topDirs,
  type DraftSurface, type Picture,
} from "../src/lib/picture.js";
import { pictureCommand, snapshotPicture, surfaceGuidance, writePicture } from "../src/commands/picture-command.js";
import { touchedHere } from "../src/commands/agent-outputs.js";
import { fakeDataGitHub } from "./helpers/fake-data-github.js";
import { roleText } from "./helpers/role-text.js";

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

describe("a surface the picture agent found but could not start is still a surface to look at", () => {
  const store = (p: Picture) => ({ data: async (path: string) => (path === "context/picture.json" ? JSON.stringify(p) : null), repo: () => null });
  const web = { name: "web app", kind: "web_page" as const, paths: ["web/app/**"], evidence: "web/app/page.tsx is a Next.js page", why: "it needs a database the sandbox does not have" };

  it("the schema takes kind and paths on an unproven entry, and still reads the old entries", () => {
    expect(validate("picture", picture({ unproven: [web] })).ok).toBe(true);
    expect(validate("picture", picture({ unproven: [{ name: "worker", why: "needs a queue" }] })).ok).toBe(true);
    expect(validate("picture", picture({ unproven: [{ name: "x", why: "y", kind: "nonsense" as never }] })).ok).toBe(false);
    expect(validate("picture", picture({ unproven: [{ name: "x", why: "y", kind: "web_page", paths: [] }] })).ok).toBe(false);
  });

  it("keeps the kind and files of a surface that was rejected for not being started", () => {
    const { kept, rejected } = checkSurfaces([{ ...api, kind: "web_page", name: "web app", paths: ["web/app/**"], proof: { started: false } }], FILES);
    expect(kept).toEqual([]);
    expect(rejected[0]).toMatchObject({ name: "web app", kind: "web_page", paths: ["web/app/**"] });
    // A catch-all or a path that matches nothing is not kept as a place.
    const wide = checkSurfaces([{ ...api, paths: ["**"], proof: { started: false } }, { ...api, name: "n", paths: ["nowhere/**"], proof: { started: false } }], FILES).rejected;
    expect(wide.every((r) => r.paths === undefined && r.kind === undefined)).toBe(true);
  });

  it("stores the kind and files of what the agent put under unproven, dropping a whole-repo path", async () => {
    const root = repo({ "web/app/page.tsx": "x" });
    const dir = repo({ "draft.json": JSON.stringify({ surfaces: [], unproven: [web, { name: "wide", kind: "web_page", paths: ["**"], why: "w" }] }) });
    const gh = fakeDataGitHub();
    const r = await writePicture({ store: new FactoryStore(gh.gh), root, dir, now: NOW });
    expect(r.picture.unproven?.[0]).toMatchObject({ name: "web app", kind: "web_page", paths: ["web/app/**"] });
    expect(r.picture.unproven?.[1]?.paths).toBeUndefined();
  });

  it("lists it to look at, keeps it out of what boots, and the look-at rule asks for a capture of it", async () => {
    const ctx = await loadContext(store(picture({ unproven: [web] })), NOW);
    expect(ctx.surfaces).toEqual([]);
    expect(ctx.lookAt.map((s) => s.name)).toEqual(["web app"]);
    expect(ctx.lookAt[0]).toMatchObject({ kind: "web_page", start: null, sizes: null, unstarted: { why: web.why } });
    const touched = touchedSurfaces(ctx.lookAt, ["web/app/dashboard/page.tsx"]);
    expect(touched.map((s) => s.name)).toEqual(["web app"]);
    expect(missingCaptures(touched, [], "verifier")[0]).toContain('web page "web app"');
    expect(touchedSurfaces(ctx.lookAt, ["docs/readme.md"])).toEqual([]);
  });

  it("does not list an entry that cannot say which files make it, and a proven surface of the same name wins", async () => {
    const proven = checkSurfaces([{ ...api, name: "web app", paths: ["web/**"] }], FILES).kept;
    const ctx = await loadContext(store(picture({ surfaces: proven, unproven: [web, { name: "worker", why: "needs a queue" }] })), NOW);
    expect(ctx.lookAt.map((s) => s.name)).toEqual(["web app"]);
    expect(ctx.lookAt[0]?.unstarted).toBeUndefined();
    const only = await loadContext(store(picture({ unproven: [{ name: "worker", why: "needs a queue" }] })), NOW);
    expect(only.lookAt).toEqual([]);
  });

  it("the guidance names it, says it could not be started, and still tells how a change to it is looked at", async () => {
    const ctx = await loadContext(store(picture({ unproven: [web] })), NOW);
    const text = surfaceGuidance(ctx);
    expect(text).toContain("web app");
    expect(text).toContain("could not start this one");
    expect(text).toContain("web/app/page.tsx is a Next.js page");
    expect(text).not.toContain("No surface is mapped");
    expect(renderContext(ctx)).toContain("could not be started: it needs a database");
  });

  it("says so when the saved picture does not read", async () => {
    const write = vi.spyOn(process.stderr, "write").mockImplementation(() => true);
    try {
      await loadContext({ data: async () => "{not json", repo: () => null }, NOW);
      expect(write.mock.calls.map((c) => String(c[0])).join("")).toContain("the factory broke: could not read the saved picture");
    } finally {
      write.mockRestore();
    }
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
    const role = roleText("picture");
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

describe("an unproven surface keeps only what the stored picture knows", () => {
  it("drops a field the agent added, so the picture still stores", async () => {
    const { cleanUnproven } = await import("../src/lib/picture.js");
    const { validate } = await import("../src/lib/schema.js");
    // Seen on a real run: the agent gave an unproven surface its start command.
    const entry = { name: "web app", why: "needs a database", evidence: "app/page.tsx", kind: "web_page", paths: ["app/**"], start: "npm run dev" };
    const clean = cleanUnproven(entry as never, ["app/page.tsx"]);
    expect(clean).toEqual({ name: "web app", why: "needs a database", evidence: "app/page.tsx", kind: "web_page", paths: ["app/**"] });
    const picture = { schema: "picture/1", built_at: NOW, commit: "abc", top_dirs: ["app"], surfaces: [], unproven: [clean] };
    expect(validate("picture", picture).ok).toBe(true);
  });
});

describe("the agent's read-only copy of the picture", () => {
  // The agent's container has no GitHub token, so it reads a copy a trusted step wrote beforehand.
  const web = checkSurfaces([{ ...api, kind: "web_page", name: "site", paths: ["web/**"], evidence: "web/app/page.tsx is a page" }], FILES).kept[0]!;
  const stored = async (files: Record<string, string>) => {
    const store = new FactoryStore(fakeDataGitHub().gh);
    await store.put(Object.entries(files).map(([path, content]) => ({ path, content })), "seed");
    return store;
  };
  const noToken = () => {
    vi.stubEnv("GH_TOKEN", "");
    vi.stubEnv("GITHUB_TOKEN", "");
    vi.stubEnv("GITHUB_REPOSITORY", "");
  };

  it("writes the picture and the notes under their data-ref paths, and nothing else", async () => {
    const store = await stored({
      "context/picture.json": JSON.stringify(picture({ surfaces: [web] })),
      "context/feature-map.md": "Pages.",
      "context/runbook.md": "Run it.",
      "notes/other.md": "Not part of the picture.",
    });
    const out = repo({});
    const wrote = await snapshotPicture({ store, out });
    expect(wrote.sort()).toEqual(["context/feature-map.md", "context/picture.json", "context/runbook.md"]);
    expect(readFileSync(join(out, "context/feature-map.md"), "utf8")).toBe("Pages.");
    expect(snapshotPaths().every((p) => p.startsWith("context/"))).toBe(true);
  });

  it("writes nothing, but still makes the folder, when there is no picture yet", async () => {
    const store = await stored({ "context/feature-map.md": "Orphan note." });
    const out = join(repo({}), "data");
    expect(await snapshotPicture({ store, out })).toEqual([]);
    expect(snapshotReader(out)).not.toBeNull();
    expect(await snapshotReader(out)!("context/feature-map.md")).toBeNull();
  });

  it("is read with no token and no store: the chooser takes the copy when its folder is there", async () => {
    const dir = repo({ "context/picture.json": JSON.stringify(picture({ surfaces: [web] })), "context/feature-map.md": "Pages." });
    const never = async (): Promise<string | null> => {
      throw new Error("the store must not be asked");
    };
    const ctx = await loadContext({ data: chooseDataReader(never, dir), repo: () => null }, NOW);
    expect(ctx.surfaces.map((s) => s.name)).toEqual(["site"]);
    expect(ctx.notes["feature-map"]).toBe("Pages.");
  });

  it("falls back to the store when there is no copy, and never reads outside the copy", async () => {
    const missing = join(repo({}), "nope");
    expect(snapshotReader(missing)).toBeNull();
    expect(await chooseDataReader(async (p) => `store:${p}`, missing)("context/picture.json")).toBe("store:context/picture.json");
    const dir = repo({ "context/picture.json": "{}" });
    expect(await snapshotReader(dir)!("../outside.txt")).toBeNull();
  });

  it("tells the surfaces a change touches from the copy alone, with no token", async () => {
    noToken();
    try {
      const dir = repo({ "context/picture.json": JSON.stringify(picture({ surfaces: [web] })) });
      const touched = await touchedHere({ changed: () => ["web/app/page.tsx"], snapshotDir: dir });
      expect(touched.map((s) => s.name)).toEqual(["site"]);
      expect(await touchedHere({ changed: () => ["docs/readme.md"], snapshotDir: dir })).toEqual([]);
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("asks nothing when there is no copy and no token", async () => {
    noToken();
    try {
      expect(await touchedHere({ changed: () => ["web/app/page.tsx"], snapshotDir: join(repo({}), "nope") })).toEqual([]);
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("picture show prints the picture from the copy without calling GitHub", async () => {
    const dir = repo({ "context/picture.json": JSON.stringify(picture({ surfaces: [web] })), "context/feature-map.md": "Pages and a form." });
    const gh = fakeDataGitHub();
    let out = "";
    const spy = vi.spyOn(process.stdout, "write").mockImplementation((s: string | Uint8Array) => {
      out += String(s);
      return true;
    });
    try {
      const rc = await pictureCommand("show", { root: repo({}) }, { gh: gh.gh, refreshDays: 4, now: NOW, setOutput: () => undefined, snapshotDir: dir });
      expect(rc).toBe(0);
    } finally {
      spy.mockRestore();
    }
    expect(out).toContain("Pages and a form.");
    expect(out).toContain('"site"');
    expect(gh.calls).toEqual([]);
  });
});
