/**
 * Setup's surface discovery. It reads a repo and lists what a person who uses
 * the product would meet: a web page, a mobile screen, a desktop window, a
 * terminal session, a generated document, or only an API. It favours no kind
 * of repo: every kind below is found the same way, from the repo's own
 * manifests, entry points, run scripts and view directories.
 *
 * A repo with no visible surface gives an empty list. Sizes are only ever read
 * from the repo itself (its responsive breakpoints, device-size resource
 * directories, a declared terminal width); when the repo does not say, the
 * sizes are null. No default viewport is invented here.
 */
import { readFileSync, readdirSync, statSync } from "node:fs";
import { basename, join } from "node:path";

export type SurfaceKind =
  | "web_page" | "mobile_screen" | "desktop_window" | "terminal_session"
  | "generated_document" | "api_only" | "none" | "other";

export const SURFACE_KINDS: readonly SurfaceKind[] = [
  "web_page", "mobile_screen", "desktop_window", "terminal_session",
  "generated_document", "api_only", "none", "other",
] as const;

export interface SurfaceSize {
  label: string;
  width: number;
  height: number | null;
  unit: "px" | "dp" | "columns";
}

export interface Surface {
  kind: SurfaceKind;
  name: string;
  /** Globs (as `matchesAny` reads them) of the files that make up this surface. */
  paths: string[];
  /** Best-effort command that starts it, from the repo's run scripts. */
  start: string | null;
  /** From the repo's own breakpoints, device targets or terminal width; null when unreadable. */
  sizes: SurfaceSize[] | null;
  /** Required for `other`: one sentence saying what it is. */
  description?: string;
  /** Accessibility or visual tools the repo already runs (axe, lighthouse, storybook, ...). */
  repo_tools?: string[];
}

export interface CaptureProfile {
  schema: "capture-profile/1";
  surfaces: Surface[];
}

const SKIP = new Set([
  "node_modules", ".git", "dist", "build", ".next", "coverage", ".factory", "vendor", "target",
  ".venv", "venv", "__pycache__", "site-packages", "Pods", ".gradle", ".dart_tool", "_build", "deps",
  "obj", "bin", ".idea", ".turbo", ".nuxt", ".svelte-kit", "out",
]);
const MAX_DEPTH = 6;
const MAX_FILES = 20000;

const MANIFESTS = new Set([
  "package.json", "pyproject.toml", "setup.py", "Pipfile", "requirements.txt", "manage.py", "Gemfile",
  "composer.json", "mix.exs", "go.mod", "Cargo.toml", "pubspec.yaml", "pom.xml", "build.gradle",
  "build.gradle.kts", "Package.swift", "CMakeLists.txt", "AndroidManifest.xml",
]);

interface Ctx {
  root: string;
  files: string[];
  manifestDirs: string[];
  read(rel: string, cap?: number): string;
}

const dirOf = (rel: string): string => {
  const i = rel.lastIndexOf("/");
  return i < 0 ? "" : rel.slice(0, i);
};
const globOf = (dir: string): string => (dir === "" ? "**" : `${dir}/**`);
const inDir = (file: string, dir: string): boolean => dir === "" || file.startsWith(`${dir}/`);
const join2 = (dir: string, rel: string): string => (dir === "" ? rel : `${dir}/${rel}`);
const cd = (dir: string, cmd: string): string => (dir === "" ? cmd : `cd ${dir} && ${cmd}`);

export function listFiles(root: string): string[] {
  const out: string[] = [];
  const walk = (dir: string, rel: string, depth: number): void => {
    if (depth > MAX_DEPTH || out.length >= MAX_FILES) return;
    let entries;
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      const r = rel === "" ? e.name : `${rel}/${e.name}`;
      if (e.isDirectory()) {
        // An .xcodeproj is a directory the discovery needs to see into.
        if (!SKIP.has(e.name) && !(e.name.startsWith(".") && e.name !== ".github")) walk(join(dir, e.name), r, depth + 1);
      } else if (e.isFile()) out.push(r);
    }
  };
  walk(root, "", 0);
  return out.sort();
}

function makeCtx(root: string): Ctx {
  const files = listFiles(root);
  const manifestDirs = [...new Set(files.filter((f) => MANIFESTS.has(basename(f))).map(dirOf))];
  const read = (rel: string, cap = 200_000): string => {
    try {
      const p = join(root, rel);
      if (statSync(p).size > cap) return readFileSync(p, "utf8").slice(0, cap);
      return readFileSync(p, "utf8");
    } catch {
      return "";
    }
  };
  return { root, files, manifestDirs, read };
}

/** The files a manifest directory owns: those whose nearest manifest directory is it. */
function owned(ctx: Ctx, dir: string): string[] {
  const deeper = ctx.manifestDirs.filter((d) => d.length > dir.length && inDir(d, dir) && d !== dir);
  return ctx.files.filter((f) => inDir(f, dir) && !deeper.some((d) => inDir(f, d)));
}

/** Globs for the directories that hold the given files; root-level files stand for themselves. */
function globsFor(files: string[]): string[] {
  const out = new Set<string>();
  for (const f of files) {
    const d = dirOf(f);
    out.add(d === "" ? f : globOf(d));
  }
  return [...out].sort();
}

const hasWord = (blob: string, name: string): boolean =>
  new RegExp(`(^|[^\\w.-])${name.replace(/[.+?^${}()|[\]\\]/g, "\\$&")}($|[^\\w-])`, "im").test(blob);

const PX_RE = /\((?:min|max)-width:\s*(\d+(?:\.\d+)?)(px|em|rem)\s*\)/gi;
const CMP_RE = /\b[wW]idth\s*(?:<=|>=|<|>)\s*(\d{3,4})\b/g;
const WEB_EXT = /\.(css|scss|sass|less|styl|html|vue|svelte|jsx|tsx|js|ts|mjs|dart|kt|java|swift|erb|blade\.php|twig|heex)$/;

function breakpoints(ctx: Ctx, files: string[], unit: "px" | "dp"): SurfaceSize[] | null {
  const found = new Set<number>();
  let scanned = 0;
  for (const f of files) {
    if (scanned >= 400) break;
    const tailwind = /(^|\/)tailwind\.config\.[cm]?[jt]s$/.test(f);
    if (!WEB_EXT.test(f) && !tailwind) continue;
    scanned++;
    const text = ctx.read(f, 100_000);
    for (const m of text.matchAll(PX_RE)) {
      const n = Number(m[1]);
      found.add(Math.round(m[2]!.toLowerCase() === "px" ? n : n * 16));
    }
    if (!/\.(css|scss|sass|less|styl)$/.test(f)) for (const m of text.matchAll(CMP_RE)) found.add(Number(m[1]));
    if (tailwind) {
      const block = /screens\s*:\s*\{([^}]*)\}/.exec(text)?.[1] ?? "";
      for (const m of block.matchAll(/['"]?[\w-]+['"]?\s*:\s*['"](\d+)px['"]/g)) found.add(Number(m[1]));
    }
  }
  for (const f of files) {
    const m = /\/values-(?:sw|w)(\d+)dp\//.exec(`/${f}`);
    if (m) found.add(Number(m[1]));
  }
  const widths = [...found].filter((n) => n >= 200 && n <= 4000).sort((a, b) => a - b);
  return widths.length === 0
    ? null
    : widths.map((w) => ({ label: `breakpoint ${w}`, width: w, height: null, unit }));
}

function terminalWidth(ctx: Ctx, dir: string, files: string[]): SurfaceSize[] | null {
  const found = new Set<number>();
  const cands = files.filter((f) => /\.(go|rs|py|ts|js|java|kt|cs|rb|md)$/.test(f)).slice(0, 300);
  for (const f of [...cands, ...ctx.files.filter((x) => dirOf(x) === dir && /^readme/i.test(basename(x)))]) {
    const text = ctx.read(f, 100_000);
    for (const m of text.matchAll(/\b(\d{2,3})[- ]?(?:columns|cols)\b/gi)) found.add(Number(m[1]));
    for (const m of text.matchAll(/(?:min|max)[_-]?(?:term(?:inal)?[_-]?)?(?:width|cols|columns)\s*[=:]\s*(\d{2,3})\b/gi)) found.add(Number(m[1]));
  }
  const widths = [...found].filter((n) => n >= 20 && n <= 400).sort((a, b) => a - b);
  return widths.length === 0 ? null : widths.map((w) => ({ label: `${w} columns`, width: w, height: null, unit: "columns" as const }));
}

function makefileRun(ctx: Ctx): string | null {
  return /^run\s*:/m.test(ctx.read("Makefile", 50_000)) ? "make run" : null;
}

const UI_DEPS = [
  "react", "vue", "svelte", "next", "vite", "@angular/core", "nuxt", "astro", "solid-js", "preact", "lit",
  "@sveltejs/kit", "gatsby", "@remix-run/react", "ember-source", "@builder.io/qwik",
];
const TEMPLATE_DEPS = ["ejs", "pug", "handlebars", "hbs", "express-handlebars", "nunjucks", "mustache-express"];
const SERVER_DEPS = ["express", "fastify", "koa", "hono", "@nestjs/core", "@hapi/hapi", "restify"];
const REPO_TOOLS: Record<string, string> = {
  "axe-core": "axe", "@axe-core/playwright": "axe", "jest-axe": "axe", "cypress-axe": "axe", lighthouse: "lighthouse",
  "@lhci/cli": "lighthouse", storybook: "storybook", "@storybook/react": "storybook", chromatic: "chromatic",
  "@percy/cli": "percy", backstopjs: "backstopjs", pa11y: "pa11y", "@playwright/test": "playwright",
};
const PDF_DEPS = ["pdfkit", "pdf-lib", "jspdf", "puppeteer-pdf", "reportlab", "weasyprint", "fpdf", "fpdf2", "docx", "python-docx", "openpyxl", "xlsxwriter"];

export function discoverSurfaces(root: string): Surface[] {
  const ctx = makeCtx(root);
  const out: Surface[] = [];
  const seen = new Set<string>();
  const claimed: string[] = [];
  const add = (s: Surface): void => {
    const key = `${s.kind}|${s.name}|${s.paths.join(",")}`;
    if (seen.has(key)) return;
    seen.add(key);
    out.push(s);
  };
  const underClaimed = (f: string): boolean =>
    claimed.some((c) => inDir(f, c) && /^(android|ios|macos|windows|linux|src-tauri)\//.test(c === "" ? f : f.slice(c.length + 1)));
  const nameFor = (dir: string, fallback?: string): string => fallback ?? (dir === "" ? basename(root) : basename(dir));
  const sized = (kind: SurfaceKind, dir: string, files: string[]): SurfaceSize[] | null =>
    kind === "terminal_session" ? terminalWidth(ctx, dir, files) : breakpoints(ctx, files, kind === "mobile_screen" ? "dp" : "px");
  const surface = (kind: SurfaceKind, name: string, dir: string, paths: string[], start: string | null, files: string[], extra: Partial<Surface> = {}): void =>
    add({ kind, name, paths, start, sizes: sized(kind, dir, files), ...extra });

  // Flutter first, so the native folders under it are not read as a second app.
  for (const f of ctx.files.filter((x) => basename(x) === "pubspec.yaml")) {
    const dir = dirOf(f);
    const text = ctx.read(f);
    if (!/^\s*flutter\s*:/m.test(text) && !/sdk:\s*flutter/.test(text)) continue;
    claimed.push(dir);
    const has = (d: string): boolean => ctx.files.some((x) => x.startsWith(`${join2(dir, d)}/`));
    const mobile = has("android") || has("ios") || !(has("windows") || has("linux") || has("macos"));
    const name = /^name:\s*(\S+)/m.exec(text)?.[1] ?? nameFor(dir);
    surface(mobile ? "mobile_screen" : "desktop_window", name, dir, [join2(dir, "lib") + "/**"], cd(dir, "flutter run"), owned(ctx, dir));
  }

  for (const dir of ctx.manifestDirs) {
    const mine = owned(ctx, dir);
    const own = (n: string): boolean => ctx.files.includes(join2(dir, n));
    const textOf = (n: string): string => (own(n) ? ctx.read(join2(dir, n)) : "");
    let uiHere = false;
    const mark = (): void => {
      uiHere = true;
    };

    // ---- JavaScript / TypeScript -------------------------------------------------
    if (own("package.json")) {
      let j: { name?: string; dependencies?: object; devDependencies?: object; scripts?: Record<string, string>; bin?: unknown } = {};
      try {
        j = JSON.parse(textOf("package.json")) as typeof j;
      } catch {
        /* an unreadable package.json says nothing */
      }
      const deps = Object.keys({ ...(j.dependencies ?? {}), ...(j.devDependencies ?? {}) });
      const has = (...n: string[]): boolean => n.some((x) => deps.includes(x));
      const name = j.name ?? nameFor(dir);
      const scripts = j.scripts ?? {};
      const script = (...names: string[]): string | null => {
        const s = names.find((n) => scripts[n] !== undefined);
        return s ? cd(dir, `npm run ${s}`) : null;
      };
      const tools = [...new Set(deps.map((d) => REPO_TOOLS[d]).filter((x): x is string => !!x))];
      const extra: Partial<Surface> = tools.length > 0 ? { repo_tools: tools } : {};
      if (has("electron", "@tauri-apps/api", "@tauri-apps/cli", "nw")) {
        claimed.push(dir);
        mark();
        surface("desktop_window", name, dir, [globOf(dir)], script("electron", "tauri:dev", "start", "dev"), mine, extra);
      } else if (has("react-native", "expo")) {
        claimed.push(dir);
        mark();
        surface("mobile_screen", name, dir, [globOf(dir)], script("ios", "android", "start"), mine, extra);
      } else if (has(...UI_DEPS)) {
        mark();
        surface("web_page", name, dir, [globOf(dir)], script("dev", "start", "serve", "preview"), mine, extra);
      } else if (has(...TEMPLATE_DEPS)) {
        const tpl = mine.filter((f) => /\.(ejs|pug|hbs|handlebars|njk|mustache)$/.test(f));
        if (tpl.length > 0) {
          mark();
          surface("web_page", name, dir, globsFor(tpl), script("dev", "start"), mine, extra);
        }
      }
      if (has("ink", "blessed", "blessed-contrib", "terminal-kit", "neo-blessed", "@oclif/core", "oclif") || (j.bin !== undefined && !uiHere)) {
        mark();
        const bin = typeof j.bin === "string" ? j.bin : j.bin && typeof j.bin === "object" ? (Object.values(j.bin as Record<string, unknown>)[0]) : null;
        const files = mine.filter((f) => /\.(m?[jt]sx?)$/.test(f));
        surface("terminal_session", name, dir, [globOf(dir)], typeof bin === "string" ? cd(dir, `node ${bin}`) : script("start", "dev"), files, extra);
      }
      if (!uiHere && has(...SERVER_DEPS)) add({ kind: "api_only", name, paths: [globOf(dir)], start: script("start", "dev", "serve"), sizes: null });
      if (!uiHere && has(...PDF_DEPS)) add({ kind: "generated_document", name, paths: [globOf(dir)], start: script("build", "start"), sizes: null });
    }

    // ---- Python ---------------------------------------------------------------------
    const pyBlob = ["pyproject.toml", "setup.py", "Pipfile"].map(textOf).join("\n")
      + ctx.files.filter((f) => dirOf(f) === dir && /^requirements.*\.txt$/.test(basename(f))).map((f) => ctx.read(f)).join("\n");
    if (pyBlob.trim() !== "" || own("manage.py")) {
      const py = (n: string): boolean => hasWord(pyBlob, n);
      const name = /^name\s*=\s*["']([^"']+)["']/m.exec(textOf("pyproject.toml"))?.[1] ?? nameFor(dir);
      const tpl = mine.filter((f) => /(^|\/)templates\//.test(f) && /\.(html|jinja2?|j2)$/.test(f));
      const scriptsBlock = /\[project\.scripts\]\s*([^[]*)/.exec(textOf("pyproject.toml"))?.[1] ?? /\[tool\.poetry\.scripts\]\s*([^[]*)/.exec(textOf("pyproject.toml"))?.[1] ?? "";
      const entry = /^\s*([\w-]+)\s*=/m.exec(scriptsBlock)?.[1];
      let web = false;
      if (own("manage.py") || py("django")) {
        if (tpl.length > 0) {
          web = true;
          surface("web_page", name, dir, globsFor(tpl), cd(dir, "python manage.py runserver"), mine);
        }
      } else if ((py("flask") || py("jinja2") || py("fastapi") || py("starlette")) && tpl.length > 0) {
        web = true;
        surface("web_page", name, dir, globsFor(tpl), cd(dir, py("flask") ? "flask run" : "uvicorn main:app"), mine);
      }
      if (py("streamlit") || py("gradio") || py("nicegui") || py("dash")) {
        web = true;
        surface("web_page", name, dir, [globOf(dir)], cd(dir, py("streamlit") ? "streamlit run app.py" : "python app.py"), mine);
      }
      let term = false;
      if (py("click") || py("typer") || py("textual") || py("urwid") || py("prompt_toolkit") || py("prompt-toolkit") || py("rich-click") || py("blessed") || py("curses")) {
        term = true;
        surface("terminal_session", name, dir, [globOf(dir)], entry ? cd(dir, `${entry} --help`) : null, mine.filter((f) => f.endsWith(".py") || /readme/i.test(f)));
      }
      if (py("pyqt5") || py("pyqt6") || py("pyside2") || py("pyside6") || py("tkinter") || py("wxpython") || py("kivy") || py("pygame")) {
        term = true;
        surface("desktop_window", name, dir, [globOf(dir)], entry ? cd(dir, entry) : null, mine);
      }
      if (py("reportlab") || py("weasyprint") || py("fpdf2") || py("python-docx") || py("xlsxwriter") || py("openpyxl")) {
        term = true;
        surface("generated_document", name, dir, [globOf(dir)], null, mine);
      }
      if (!web && !term && (py("flask") || py("fastapi") || py("django") || py("starlette") || py("aiohttp") || py("sanic"))) {
        add({ kind: "api_only", name, paths: [globOf(dir)], start: own("manage.py") ? cd(dir, "python manage.py runserver") : null, sizes: null });
      }
    }

    // ---- Ruby -----------------------------------------------------------------------
    if (own("Gemfile")) {
      const gem = textOf("Gemfile");
      const rb = (n: string): boolean => new RegExp(`gem\\s+['"]${n}['"]`).test(gem);
      const views = mine.filter((f) => /(^|\/)views\//.test(f) && /\.(erb|haml|slim|html)$/.test(f));
      if ((rb("rails") || rb("sinatra") || rb("hanami")) && views.length > 0) {
        const paths = globsFor(views);
        for (const extra of ["app/assets", "app/javascript", "public"]) if (mine.some((f) => f.startsWith(`${join2(dir, extra)}/`))) paths.push(`${join2(dir, extra)}/**`);
        surface("web_page", nameFor(dir), dir, [...new Set(paths)].sort(), rb("rails") ? cd(dir, "bin/rails server") : cd(dir, "bundle exec rackup"), mine);
      } else if (rb("rails") || rb("sinatra") || rb("grape")) {
        add({ kind: "api_only", name: nameFor(dir), paths: [globOf(dir)], start: rb("rails") ? cd(dir, "bin/rails server") : null, sizes: null });
      }
      if (rb("thor") || rb("tty-prompt") || rb("tty-table") || rb("commander") || rb("gli")) surface("terminal_session", nameFor(dir), dir, [globOf(dir)], null, mine);
    }

    // ---- PHP ------------------------------------------------------------------------
    if (own("composer.json")) {
      const c = textOf("composer.json");
      const views = mine.filter((f) => /\.(blade\.php|twig)$/.test(f));
      if (/laravel\/framework|symfony\/twig-bundle|twig\/twig|slim\/twig-view/.test(c) && views.length > 0) {
        surface("web_page", nameFor(dir), dir, globsFor(views), /laravel\/framework/.test(c) ? cd(dir, "php artisan serve") : null, mine);
      } else if (/laravel\/framework|slim\/slim|symfony\/framework-bundle/.test(c)) {
        add({ kind: "api_only", name: nameFor(dir), paths: [globOf(dir)], start: /laravel\/framework/.test(c) ? cd(dir, "php artisan serve") : null, sizes: null });
      }
      if (/symfony\/console|laravel\/prompts|php-tui/.test(c) && !/laravel\/framework/.test(c)) surface("terminal_session", nameFor(dir), dir, [globOf(dir)], null, mine);
    }

    // ---- Elixir ---------------------------------------------------------------------
    if (own("mix.exs")) {
      const mix = textOf("mix.exs");
      const tpl = mine.filter((f) => /\.(heex|eex|leex|html\.eex)$/.test(f));
      if (/:phoenix\b/.test(mix) && tpl.length > 0) surface("web_page", nameFor(dir), dir, globsFor(tpl), cd(dir, "mix phx.server"), mine);
      else if (/:phoenix\b|:plug\b/.test(mix)) add({ kind: "api_only", name: nameFor(dir), paths: [globOf(dir)], start: /:phoenix\b/.test(mix) ? cd(dir, "mix phx.server") : null, sizes: null });
      if (/:ratatouille|:owl\b|:optimus|:ex_termbox/.test(mix)) surface("terminal_session", nameFor(dir), dir, [globOf(dir)], null, mine);
    }

    // ---- Go -------------------------------------------------------------------------
    if (own("go.mod")) {
      const mod = textOf("go.mod");
      const goFiles = mine.filter((f) => f.endsWith(".go"));
      const mains = goFiles.filter((f) => /^package main\b/m.test(ctx.read(f, 20_000)));
      const goStart = ((): string | null => {
        const cmdMain = mains.find((f) => /(^|\/)cmd\/[^/]+\/[^/]+\.go$/.test(f));
        if (cmdMain) return cd(dir, `go run ./${dirOf(cmdMain).slice(dir === "" ? 0 : dir.length + 1)}`);
        return mains.length > 0 ? cd(dir, "go run .") : null;
      })();
      const imp = (name: string): string[] => goFiles.filter((f) => ctx.read(f, 50_000).includes(`"${name}`));
      const tui = ["charmbracelet/bubbletea", "rivo/tview", "gdamore/tcell", "jroimartin/gocui", "charmbracelet/bubbles"].some((m) => mod.includes(m));
      // A command-line program using only the standard library: a main package
      // that reads its arguments or the `flag` package and does not serve HTTP.
      const stdCli = mains.some((f) => /os\.Args|"flag"/.test(ctx.read(f, 50_000))) && imp("net/http").length === 0;
      const cli = stdCli || ["spf13/cobra", "urfave/cli", "alecthomas/kong", "spf13/pflag", "jessevdk/go-flags", "peterbourgon/ff"].some((m) => mod.includes(m));
      if (cli || tui) {
        const cmdFiles = goFiles.filter((f) => /(^|\/)cmd\//.test(f));
        surface("terminal_session", nameFor(dir), dir, cmdFiles.length > 0 ? [join2(dir, "cmd") + "/**"] : [globOf(dir)], goStart, mine);
      }
      const tplFiles = mine.filter((f) => /\.(html|tmpl|gohtml)$/.test(f));
      if (imp("html/template").length > 0 && tplFiles.length > 0) surface("web_page", nameFor(dir), dir, globsFor(tplFiles), goStart, mine);
      else if (!cli && !tui && ["gin-gonic/gin", "labstack/echo", "go-chi/chi", "gofiber/fiber", "gorilla/mux"].some((m) => mod.includes(m))) {
        add({ kind: "api_only", name: nameFor(dir), paths: [globOf(dir)], start: goStart, sizes: null });
      }
    }

    // ---- Rust -----------------------------------------------------------------------
    if (own("Cargo.toml")) {
      const cargo = textOf("Cargo.toml");
      const rs = (n: string): boolean => new RegExp(`^\\s*${n}\\s*(=|\\.)`, "m").test(cargo) || new RegExp(`^\\[(dependencies|dev-dependencies)\\.${n}\\]`, "m").test(cargo);
      const name = /^name\s*=\s*"([^"]+)"/m.exec(cargo)?.[1] ?? nameFor(dir);
      if (rs("tauri")) {
        const parent = basename(dir) === "src-tauri" ? dirOf(dir) : dir;
        claimed.push(parent);
        surface("desktop_window", name, parent, [globOf(parent)], cd(parent, "cargo tauri dev"), mine);
      } else if (rs("iced") || rs("eframe") || rs("egui") || rs("slint") || rs("gtk4") || rs("gtk") || rs("fltk")) {
        surface("desktop_window", name, dir, [globOf(dir)], cd(dir, "cargo run"), mine);
      } else if (rs("yew") || rs("leptos") || rs("dioxus") || rs("sycamore")) {
        surface("web_page", name, dir, [globOf(dir)], cd(dir, "trunk serve"), mine);
      } else if (rs("ratatui") || rs("tui") || rs("cursive") || rs("crossterm") || rs("clap") || rs("structopt")) {
        surface("terminal_session", name, dir, [globOf(dir)], cd(dir, "cargo run"), mine);
      } else if ((rs("axum") || rs("rocket") || rs("actix-web") || rs("warp")) && !(rs("askama") || rs("tera") || rs("maud") || rs("minijinja"))) {
        add({ kind: "api_only", name, paths: [globOf(dir)], start: cd(dir, "cargo run"), sizes: null });
      }
      if ((rs("axum") || rs("rocket") || rs("actix-web")) && (rs("askama") || rs("tera") || rs("maud") || rs("minijinja"))) {
        const tpl = mine.filter((f) => /(^|\/)templates\//.test(f) && /\.(html|j2|jinja|tera)$/.test(f));
        surface("web_page", name, dir, tpl.length > 0 ? globsFor(tpl) : [globOf(dir)], cd(dir, "cargo run"), mine);
      }
    }

    // ---- JVM and Android ------------------------------------------------------------
    if (own("AndroidManifest.xml") && /<application\b/.test(textOf("AndroidManifest.xml")) && !underClaimed(join2(dir, "AndroidManifest.xml"))) {
      const module = /\/src\/[^/]+$/.test(`/${dir}`) ? dir.replace(/\/?src\/[^/]+$/, "") : dir;
      if (!claimed.some((c) => inDir(module, c))) {
        mark();
        const mfiles = ctx.files.filter((f) => inDir(f, module));
        surface("mobile_screen", nameFor(module), module, [globOf(module)], "./gradlew installDebug", mfiles);
      }
    }
    for (const b of ["pom.xml", "build.gradle", "build.gradle.kts"]) {
      if (!own(b) || uiHere) continue;
      const t = textOf(b);
      if (/javafx|org\.openjfx|org\.jetbrains\.compose|swing/i.test(t)) surface("desktop_window", nameFor(dir), dir, [globOf(dir)], null, mine);
      else if (/picocli|clikt|jline|lanterna/i.test(t)) surface("terminal_session", nameFor(dir), dir, [globOf(dir)], null, mine);
      else if (/thymeleaf|freemarker|mustache|jte/i.test(t)) {
        const tpl = mine.filter((f) => /(^|\/)templates\//.test(f) && /\.(html|ftl|ftlh|mustache|jte)$/.test(f));
        if (tpl.length > 0) surface("web_page", nameFor(dir), dir, globsFor(tpl), b === "pom.xml" ? cd(dir, "mvn spring-boot:run") : cd(dir, "./gradlew bootRun"), mine);
      } else if (/spring-boot-starter-web|ktor|micronaut|quarkus/i.test(t)) {
        add({ kind: "api_only", name: nameFor(dir), paths: [globOf(dir)], start: b === "pom.xml" ? cd(dir, "mvn spring-boot:run") : cd(dir, "./gradlew bootRun"), sizes: null });
      }
      break;
    }

    // ---- Swift ----------------------------------------------------------------------
    if (own("Package.swift") && /ArgumentParser|swift-argument-parser/.test(textOf("Package.swift"))) {
      surface("terminal_session", nameFor(dir), dir, [globOf(dir)], cd(dir, "swift run"), mine);
    }

    // ---- Qt (CMake) -----------------------------------------------------------------
    if (own("CMakeLists.txt") && /find_package\(\s*Qt|Qt[56]?::Widgets|Qt[56]?::Quick|wxWidgets|GTK/i.test(textOf("CMakeLists.txt"))) {
      surface("desktop_window", nameFor(dir), dir, [globOf(dir)], null, mine);
    }
  }

  // ---- .NET (project files can sit anywhere) ---------------------------------------------
  for (const f of ctx.files.filter((x) => x.endsWith(".csproj") || x.endsWith(".fsproj"))) {
    const dir = dirOf(f);
    const text = ctx.read(f, 50_000);
    const mine = ctx.files.filter((x) => inDir(x, dir));
    const name = basename(f).replace(/\.[cf]sproj$/, "");
    if (/<UseMaui>\s*true/i.test(text)) surface("mobile_screen", name, dir, [globOf(dir)], cd(dir, "dotnet build -t:Run"), mine);
    else if (/<UseWPF>\s*true|<UseWindowsForms>\s*true|Avalonia|Uno\.WinUI/i.test(text)) surface("desktop_window", name, dir, [globOf(dir)], cd(dir, "dotnet run"), mine);
    else if (/Microsoft\.NET\.Sdk\.Web|Sdk\.Razor/i.test(text)) {
      const tpl = mine.filter((x) => /\.(cshtml|razor)$/.test(x));
      if (tpl.length > 0) surface("web_page", name, dir, globsFor(tpl), cd(dir, "dotnet run"), mine);
      else add({ kind: "api_only", name, paths: [globOf(dir)], start: cd(dir, "dotnet run"), sizes: null });
    } else if (/Spectre\.Console|Terminal\.Gui|System\.CommandLine|CommandLineParser|Cocona/i.test(text)) surface("terminal_session", name, dir, [globOf(dir)], cd(dir, "dotnet run"), mine);
  }

  // ---- iOS and macOS Xcode projects ------------------------------------------------------
  for (const f of ctx.files.filter((x) => /\.xcodeproj\/project\.pbxproj$/.test(x))) {
    const dir = dirOf(dirOf(f));
    if (claimed.some((c) => inDir(dir, c))) continue;
    const text = ctx.read(f, 300_000);
    if (!/com\.apple\.product-type\.application/.test(text)) continue;
    const mac = /SDKROOT\s*=\s*macosx/.test(text) && !/SDKROOT\s*=\s*iphoneos/.test(text);
    const name = basename(dirOf(f)).replace(/\.xcodeproj$/, "");
    surface(mac ? "desktop_window" : "mobile_screen", name, dir, [globOf(dir)], null, ctx.files.filter((x) => inDir(x, dir)));
  }

  // ---- Qt without CMake, and generated documents from source ----------------------------
  for (const f of ctx.files.filter((x) => x.endsWith(".pro"))) {
    const dir = dirOf(f);
    if (/QT\s*\+=.*(widgets|quick|gui)/.test(ctx.read(f, 50_000))) surface("desktop_window", basename(f, ".pro"), dir, [globOf(dir)], null, ctx.files.filter((x) => inDir(x, dir)));
  }
  const docs = ctx.files.filter((f) => /\.(tex|typ)$/.test(f) && !/\.(cls|sty)$/.test(f));
  if (docs.length > 0) {
    const mains = docs.filter((f) => /\\documentclass/.test(ctx.read(f, 5000)) || f.endsWith(".typ"));
    for (const f of mains.length > 0 ? mains : []) {
      surface("generated_document", basename(f).replace(/\.[^.]+$/, ""), dirOf(f), globsFor([f]), f.endsWith(".typ") ? `typst compile ${f}` : `latexmk -pdf ${f}`, []);
    }
  }

  // ---- Plain HTML not already part of a surface -------------------------------------------
  const covered = (f: string): boolean => out.some((s) => s.paths.some((p) => matchesGlob(p, f)));
  const html = ctx.files.filter((f) => f.endsWith(".html") && !covered(f));
  if (html.length > 0) {
    const byDir = new Map<string, string[]>();
    for (const f of html) byDir.set(dirOf(f), [...(byDir.get(dirOf(f)) ?? []), f]);
    for (const [dir, fs] of byDir) {
      const own = ctx.files.filter((f) => inDir(f, dir));
      if (dir === "") {
        add({ kind: "web_page", name: basename(root), paths: fs.sort(), start: makefileRun(ctx), sizes: breakpoints(ctx, own.filter((f) => dirOf(f) === ""), "px") });
      } else {
        add({ kind: "web_page", name: basename(dir), paths: [`${dir}/**/*.html`], start: null, sizes: breakpoints(ctx, own, "px") });
      }
    }
  }

  return out.sort((a, b) => (a.paths[0] ?? "").localeCompare(b.paths[0] ?? "") || a.kind.localeCompare(b.kind) || a.name.localeCompare(b.name));
}

/** The same glob reading `ui-paths.ts` has, without importing it (it imports this module). */
function matchesGlob(glob: string, path: string): boolean {
  let re = "";
  for (let i = 0; i < glob.length; i++) {
    const c = glob[i]!;
    if (c === "*") {
      if (glob[i + 1] === "*") {
        re += ".*";
        i++;
        if (glob[i + 1] === "/") i++;
      } else re += "[^/]*";
    } else re += c.replace(/[.+?^${}()|[\]\\]/g, "\\$&");
  }
  return new RegExp(`^${re}$`).test(path);
}

export function captureProfile(root: string): CaptureProfile {
  return { schema: "capture-profile/1", surfaces: discoverSurfaces(root) };
}

/** Kinds a person looks at, so a change to their files is a change they would see. */
export const VISIBLE_KINDS: readonly SurfaceKind[] = [
  "web_page", "mobile_screen", "desktop_window", "terminal_session", "generated_document",
];
