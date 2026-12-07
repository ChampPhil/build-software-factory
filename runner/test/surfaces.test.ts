import { describe, it, expect } from "vitest";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { discoverSurfaces, captureProfile } from "../src/lib/surfaces.js";
import { detectUiPaths } from "../src/lib/ui-paths.js";
import { guidanceFor, guidanceForProfile, SURFACE_GUIDANCE } from "../src/lib/surface-guidance.js";
import { assertValid, validate } from "../src/lib/schema.js";
import { surfacesCommand } from "../src/commands/surfaces-command.js";

function repo(files: Record<string, string>): string {
  const root = mkdtempSync(join(tmpdir(), "bsf-surf-"));
  for (const [rel, text] of Object.entries(files)) {
    const p = join(root, rel);
    mkdirSync(dirname(p), { recursive: true });
    writeFileSync(p, text);
  }
  return root;
}

describe("surface discovery", () => {
  it("finds a React app, with sizes only from its own breakpoints", () => {
    const root = repo({
      "package.json": JSON.stringify({ name: "shop", dependencies: { react: "1" }, scripts: { dev: "vite" } }),
      "src/App.css": "@media (max-width: 768px) { .a { color: red } }\n@media (min-width: 1024px) { .a { color: blue } }",
    });
    const s = discoverSurfaces(root);
    expect(s).toHaveLength(1);
    expect(s[0]).toMatchObject({ kind: "web_page", name: "shop", paths: ["**"], start: "npm run dev" });
    expect(s[0]!.sizes!.map((z) => z.width)).toEqual([768, 1024]);
    assertValid("capture-profile", captureProfile(root));
  });

  it("gives null sizes, not a default viewport, when the repo states none", () => {
    const root = repo({ "package.json": JSON.stringify({ dependencies: { vue: "3" } }), "src/a.vue": "<template/>" });
    expect(discoverSurfaces(root)[0]!.sizes).toBeNull();
  });

  it("finds a server-rendered Django app through its templates", () => {
    const root = repo({
      "manage.py": "# django",
      "requirements.txt": "Django==5.0\n",
      "shop/templates/shop/list.html": "<html></html>",
      "shop/views.py": "x = 1",
    });
    const s = discoverSurfaces(root);
    expect(s).toHaveLength(1);
    expect(s[0]).toMatchObject({ kind: "web_page", paths: ["shop/templates/shop/**"], start: "python manage.py runserver" });
    expect(detectUiPaths(root)).toEqual(["shop/templates/shop/**"]);
  });

  it("finds a Go cobra CLI as a terminal session", () => {
    const root = repo({
      "go.mod": "module example.com/tool\n\nrequire github.com/spf13/cobra v1.8.0\n",
      "main.go": "package main\nfunc main() {}\n",
      "cmd/root.go": "package cmd\n",
      "README.md": "Output is laid out for 100 columns.",
    });
    const s = discoverSurfaces(root);
    expect(s).toHaveLength(1);
    expect(s[0]).toMatchObject({ kind: "terminal_session", paths: ["cmd/**"], start: "go run ." });
    expect(s[0]!.sizes).toEqual([{ label: "100 columns", width: 100, height: null, unit: "columns" }]);
    expect(detectUiPaths(root)).toEqual(["cmd/**"]);
  });

  it("gives an empty list for a library with no UI", () => {
    const root = repo({
      "package.json": JSON.stringify({ name: "lib", dependencies: { lodash: "4" } }),
      "src/index.ts": "export const a = 1;",
      "pyproject.toml": '[project]\nname = "x"\ndependencies = ["requests"]\n',
    });
    expect(discoverSurfaces(root)).toEqual([]);
    expect(detectUiPaths(root)).toEqual([]);
    expect(captureProfile(root).surfaces).toEqual([]);
  });

  it("gives one entry per surface in a monorepo, and an API-only package is not UI", () => {
    const root = repo({
      "apps/web/package.json": JSON.stringify({ name: "web", dependencies: { next: "14", react: "18" } }),
      "apps/cli/package.json": JSON.stringify({ name: "mycli", bin: { mycli: "bin/cli.js" } }),
      "apps/api/package.json": JSON.stringify({ name: "api", dependencies: { express: "4" } }),
    });
    const s = discoverSurfaces(root);
    expect(s.map((x) => [x.kind, x.name])).toEqual([
      ["api_only", "api"],
      ["terminal_session", "mycli"],
      ["web_page", "web"],
    ]);
    expect(detectUiPaths(root)).toEqual(["apps/cli/**", "apps/web/**"]);
    expect(s.find((x) => x.name === "mycli")!.start).toBe("cd apps/cli && node bin/cli.js");
  });

  it("finds a Flutter app as one mobile surface, not three", () => {
    const root = repo({
      "pubspec.yaml": "name: notes\ndependencies:\n  flutter:\n    sdk: flutter\n",
      "lib/main.dart": "final narrow = MediaQuery.of(c).size.width < 600;",
      "android/app/src/main/AndroidManifest.xml": "<manifest><application/></manifest>",
      "ios/Runner.xcodeproj/project.pbxproj": "com.apple.product-type.application SDKROOT = iphoneos",
    });
    const s = discoverSurfaces(root);
    expect(s).toHaveLength(1);
    expect(s[0]).toMatchObject({ kind: "mobile_screen", name: "notes", paths: ["lib/**"], start: "flutter run" });
    expect(s[0]!.sizes).toEqual([{ label: "breakpoint 600", width: 600, height: null, unit: "dp" }]);
  });

  it("covers desktop, native mobile and plain html", () => {
    const root = repo({
      "desk/package.json": JSON.stringify({ name: "desk", dependencies: { electron: "30" }, scripts: { start: "electron ." } }),
      "droid/app/src/main/AndroidManifest.xml": "<manifest><application/></manifest>",
      "site/index.html": "<html></html>",
      "tui/Cargo.toml": '[package]\nname = "tui"\n[dependencies]\nratatui = "0.26"\n',
      "wpf/App.csproj": "<Project><PropertyGroup><UseWPF>true</UseWPF></PropertyGroup></Project>",
    });
    const kinds = Object.fromEntries(discoverSurfaces(root).map((x) => [x.name, x.kind]));
    expect(kinds).toMatchObject({ desk: "desktop_window", app: "mobile_screen", site: "web_page", tui: "terminal_session", App: "desktop_window" });
  });

  it("writes a valid profile with `surfaces discover --write`", () => {
    const root = repo({ "package.json": JSON.stringify({ dependencies: { svelte: "4" } }) });
    expect(surfacesCommand("discover", { root, write: true })).toBe(0);
    const doc = JSON.parse(readFileSync(join(root, ".factory/definition/capture-profile.json"), "utf8"));
    assertValid("capture-profile", doc);
    expect(doc.surfaces[0].kind).toBe("web_page");
  });
});

describe("capture profile schema and guidance", () => {
  it("requires a sentence for kind other", () => {
    const base = { schema: "capture-profile/1", surfaces: [{ kind: "other", name: "x", paths: [], start: null, sizes: null }] };
    expect(validate("capture-profile", base).ok).toBe(false);
    base.surfaces[0] = { ...base.surfaces[0]!, description: "A voice interface." } as never;
    expect(validate("capture-profile", base).ok).toBe(true);
  });

  it("has written guidance for every kind and limits nothing", () => {
    for (const k of Object.keys(SURFACE_GUIDANCE)) expect(SURFACE_GUIDANCE[k as keyof typeof SURFACE_GUIDANCE].length).toBeGreaterThan(40);
    expect(guidanceFor({ kind: "other", description: "A voice interface." })).toBe("A voice interface.");
    expect(guidanceForProfile([])).toBe(SURFACE_GUIDANCE.none);
  });
});

describe("a Go command-line program that uses only the standard library", () => {
  it("is a terminal session, not no surface", () => {
    const root = repo({
      "go.mod": "module example.com/tally\n\ngo 1.22\n",
      "cmd/tally/main.go": 'package main\n\nimport (\n\t"flag"\n\t"os"\n)\n\nfunc main() { fs := flag.NewFlagSet("tally", flag.ContinueOnError); _ = fs.Parse(os.Args[1:]) }\n',
      "internal/tally/tally.go": "package tally\n",
    });
    const s = discoverSurfaces(root);
    expect(s).toHaveLength(1);
    expect(s[0]).toMatchObject({ kind: "terminal_session", start: "go run ./cmd/tally" });
  });
  it("a program that serves HTTP is not taken for one", () => {
    const root = repo({ "go.mod": "module example.com/s\n", "main.go": 'package main\n\nimport (\n\t"flag"\n\t"net/http"\n)\n\nfunc main() { flag.Parse(); _ = http.ListenAndServe(":80", nil) }\n' });
    expect(discoverSurfaces(root).map((x) => x.kind)).not.toContain("terminal_session");
  });
});
