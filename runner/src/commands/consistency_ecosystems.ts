/**
 * Per-ecosystem adapters for the consistency checks.
 *
 * Three checks compare two artifacts that should agree: a README's commands
 * against the scripts a repo defines, a manifest's dependencies against its
 * lockfile, and a runbook's commands against what those scripts do. They were
 * written against `package.json` and `package-lock.json`, so a repo in any
 * other ecosystem got "not applicable" and fewer checks.
 *
 * Each ecosystem here answers the same two questions in its own terms:
 *
 * - where do this repo's runnable scripts live, and how does a README invoke
 *   them (`ScriptSource`);
 * - which file declares the dependencies, which file locks them, and how are
 *   names written in each (`LockPlan`).
 *
 * Where an answer cannot be read from files (Gradle and Maven define tasks in
 * build logic; Rails and `mix` carry built-in tasks no file lists) the source
 * says so, and the check reports "not applicable" with that reason. It never
 * guesses, because a guess here is a false finding about someone's repo.
 */

export interface EcoCtx {
  /** File text, or null when the file does not exist. */
  readonly read: (path: string) => string | null;
  readonly exists: (path: string) => boolean;
  /** Repo-relative paths, for ecosystems whose manifest name varies (`*.csproj`). */
  readonly files: readonly string[];
}

export interface ScriptSource {
  readonly id: string;
  /** The file the scripts come from, named in findings. */
  readonly manifest: string;
  /** Script name to body text; null when the scripts cannot be listed from files. */
  readonly scripts: Readonly<Record<string, string>> | null;
  /** Why `scripts` is null, or why a missing name cannot be judged. */
  readonly why?: string;
  /** Whether "the README names something this does not define" is a sound claim. */
  readonly judgeMissing: boolean;
  /** Script names a README's fenced blocks tell people to run. */
  readonly documented: (markdown: string) => readonly string[];
  /** Names that are legitimately not scripts (a tool a dependency provides). */
  readonly exempt: (name: string) => boolean;
  /** Matches the runbook telling someone to run the script. */
  readonly invokes: (name: string) => RegExp;
  /** How a person types it, for messages. */
  readonly display: (name: string) => string;
}

export interface LockPlan {
  readonly id: string;
  readonly manifest: string;
  /** The lockfile present, or null when the repo has none of this ecosystem's. */
  readonly lockfile: string | null;
  /** Dependencies not carried by the lockfile; empty when either side could not be read. */
  readonly unlocked: readonly string[];
}

/* ------------------------------------------------------------------ shared */

function escapeRe(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** Bodies of fenced code blocks, same rule as the npm reader: prose is not an instruction. */
function fencedBodies(markdown: string): readonly string[] {
  const out: string[] = [];
  for (const block of markdown.matchAll(/```[a-z]*\n([\s\S]*?)```/g)) out.push(block[1] ?? "");
  return out;
}

function collect(markdown: string, re: RegExp, group = 1): readonly string[] {
  const names = new Set<string>();
  for (const body of fencedBodies(markdown)) {
    for (const m of body.matchAll(re)) {
      const name = m[group];
      if (name !== undefined) names.add(name);
    }
  }
  return [...names].sort();
}

function tryJson(text: string | null): unknown {
  if (text === null) return null;
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return null;
  }
}

function asRecord(v: unknown): Record<string, unknown> | null {
  return typeof v === "object" && v !== null && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
}

/** Transitive bodies: a script's text plus the text of what it calls, cycle-safe. */
function inlineRefs(defs: ReadonlyMap<string, { body: string; refs: readonly string[] }>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const name of defs.keys()) {
    const parts: string[] = [];
    const seen = new Set<string>();
    const walk = (n: string): void => {
      if (seen.has(n)) return;
      seen.add(n);
      const d = defs.get(n);
      if (d === undefined) return;
      parts.push(d.body);
      for (const r of d.refs) walk(r);
    };
    walk(name);
    out[name] = parts.join("\n");
  }
  return out;
}

/* -------------------------------------------------------------------- TOML */

interface TomlSection {
  readonly header: string;
  readonly body: string;
}

/** Just enough TOML: section headers and the text under each. */
function tomlSections(text: string): readonly TomlSection[] {
  const out: { header: string; lines: string[] }[] = [];
  let cur: { header: string; lines: string[] } | null = null;
  for (const raw of text.split(/\r?\n/)) {
    const h = /^\s*\[\[?\s*([^\]]+?)\s*\]\]?\s*(?:#.*)?$/.exec(raw);
    if (h?.[1] !== undefined) {
      cur = { header: h[1].replace(/["']/g, ""), lines: [] };
      out.push(cur);
    } else if (cur !== null) cur.lines.push(raw.replace(/(^|\s)#.*$/, "$1"));
  }
  return out.map((s) => ({ header: s.header, body: s.lines.join("\n") }));
}

function tomlKeys(body: string): readonly string[] {
  const keys: string[] = [];
  for (const line of body.split("\n")) {
    const m = /^\s*(?:"([^"]+)"|'([^']+)'|([A-Za-z0-9_.-]+))\s*=/.exec(line);
    const k = m?.[1] ?? m?.[2] ?? m?.[3];
    if (k !== undefined) keys.push(k);
  }
  return keys;
}

function tomlString(body: string, key: string): string | null {
  const m = new RegExp(`^\\s*${escapeRe(key)}\\s*=\\s*["']([^"']*)["']`, "m").exec(body);
  return m?.[1] ?? null;
}

/* ------------------------------------------------------------------ Python */

const normPy = (s: string): string => s.toLowerCase().replace(/[-_.]+/g, "-");

function pyDeclared(pyproject: string | null, pipfile: string | null): readonly string[] {
  const names = new Set<string>();
  if (pyproject !== null) {
    for (const s of tomlSections(pyproject)) {
      if (s.header === "project") {
        const m = /^\s*dependencies\s*=\s*\[([\s\S]*?)\]\s*$/m.exec(s.body) ?? /^\s*dependencies\s*=\s*\[([\s\S]*?)\n\s*\]/m.exec(s.body);
        for (const str of (m?.[1] ?? "").matchAll(/["']\s*([A-Za-z0-9][A-Za-z0-9._-]*)/g)) if (str[1] !== undefined) names.add(normPy(str[1]));
      } else if (/^tool\.poetry\.(dependencies|dev-dependencies|group\.[^.]+\.dependencies)$/.test(s.header)) {
        for (const k of tomlKeys(s.body)) if (k.toLowerCase() !== "python") names.add(normPy(k));
      }
    }
  }
  if (pipfile !== null) {
    for (const s of tomlSections(pipfile)) {
      if (s.header === "packages" || s.header === "dev-packages") for (const k of tomlKeys(s.body)) names.add(normPy(k));
    }
  }
  return [...names];
}

function pyLockedNames(lockText: string): Set<string> {
  const out = new Set<string>();
  for (const m of lockText.matchAll(/^name\s*=\s*"([^"]+)"/gm)) if (m[1] !== undefined) out.add(normPy(m[1]));
  return out;
}

function pythonSource(ctx: EcoCtx): ScriptSource | null {
  const pyproject = ctx.read("pyproject.toml");
  const pipfile = ctx.read("Pipfile");
  if (pyproject === null && pipfile === null) return null;
  const names = new Set<string>();
  for (const [text, isPipfile] of [[pyproject, false], [pipfile, true]] as const) {
    if (text === null) continue;
    for (const s of tomlSections(text)) {
      const h = s.header;
      if (isPipfile ? h === "scripts" : /^(project\.(gui-)?scripts|tool\.poetry\.scripts|tool\.pdm\.scripts|tool\.hatch\.envs\.[^.]+\.scripts)$/.test(h)) {
        for (const k of tomlKeys(s.body)) names.add(k);
      }
      const sub = /^tool\.pdm\.scripts\.([^.]+)$/.exec(h);
      if (sub?.[1] !== undefined) names.add(sub[1]);
    }
  }
  const known = new Set(pyDeclared(pyproject, pipfile));
  for (const lock of ["uv.lock", "poetry.lock"]) {
    const t = ctx.read(lock);
    if (t !== null) for (const n of pyLockedNames(t)) known.add(n);
  }
  return {
    id: "python",
    manifest: pyproject !== null ? "pyproject.toml" : "Pipfile",
    scripts: Object.fromEntries([...names].map((n) => [n, ""])),
    judgeMissing: true,
    // `poetry run pytest` runs a tool a dependency provides, not a script the
    // project defines, so a name that is a declared or locked package is fine.
    exempt: (n) => /^python[0-9.]*$/.test(n) || known.has(normPy(n)),
    documented: (md) =>
      collect(md, /\b(?:poetry|uv|pipenv|pdm|hatch)\s+run\s+([A-Za-z][A-Za-z0-9_.-]*)(?=\s|$|[;&|])/gm).filter((n) => !n.endsWith(".py")),
    invokes: (n) => new RegExp(`\\b(?:poetry|uv|pipenv|pdm|hatch)\\s+run\\s+${escapeRe(n)}(?![\\w:.-])`),
    display: (n) => `poetry run ${n}`,
  };
}

function pythonLock(ctx: EcoCtx): LockPlan | null {
  const pyproject = ctx.read("pyproject.toml");
  const pipfile = ctx.read("Pipfile");
  if (pyproject === null && pipfile === null) return null;
  const declared = pyDeclared(pyproject, pipfile);
  const manifest = pyproject !== null ? "pyproject.toml" : "Pipfile";
  let lockfile: string | null = null;
  let locked: Set<string> | null = null;
  if (pyproject !== null) {
    for (const cand of ["uv.lock", "poetry.lock"]) {
      const t = ctx.read(cand);
      if (t !== null) {
        lockfile = cand;
        locked = pyLockedNames(t);
        break;
      }
    }
  }
  if (lockfile === null && pipfile !== null) {
    const t = ctx.read("Pipfile.lock");
    if (t !== null) {
      lockfile = "Pipfile.lock";
      const j = asRecord(tryJson(t));
      locked = j === null ? null : new Set([...Object.keys(asRecord(j["default"]) ?? {}), ...Object.keys(asRecord(j["develop"]) ?? {})].map(normPy));
    }
  }
  const unlocked = locked === null ? [] : declared.filter((d) => !locked.has(d));
  return { id: "python", manifest: lockfile === "Pipfile.lock" ? "Pipfile" : manifest, lockfile, unlocked };
}

/* -------------------------------------------------------------------- Rust */

function cargoSource(ctx: EcoCtx): ScriptSource | null {
  const cargo = ctx.read("Cargo.toml");
  if (cargo === null) return null;
  const sections = tomlSections(cargo);
  const bins = new Set<string>();
  let pkgName: string | null = null;
  let workspace = false;
  for (const s of sections) {
    if (s.header === "bin") {
      const n = tomlString(s.body, "name");
      if (n !== null) bins.add(n);
    } else if (s.header === "package") pkgName = tomlString(s.body, "name");
    else if (s.header === "workspace" && /^\s*members\s*=/m.test(s.body)) workspace = true;
  }
  if (pkgName !== null) bins.add(pkgName);
  const aliases: Record<string, string> = {};
  for (const f of [".cargo/config.toml", ".cargo/config"]) {
    const t = ctx.read(f);
    if (t === null) continue;
    for (const s of tomlSections(t)) {
      if (s.header !== "alias") continue;
      for (const m of s.body.matchAll(/^\s*([A-Za-z0-9_-]+)\s*=\s*(.+)$/gm)) {
        if (m[1] !== undefined) aliases[m[1]] = `cargo ${(m[2] ?? "").replace(/["'[\],]/g, " ")}`;
      }
    }
  }
  const scripts: Record<string, string> = { ...aliases };
  for (const b of bins) scripts[b] = scripts[b] ?? "";
  return {
    id: "cargo",
    manifest: "Cargo.toml",
    scripts,
    // A workspace's binaries live in member manifests this does not open.
    judgeMissing: !workspace,
    ...(workspace ? { why: "Cargo workspace members define their own binaries, which are not listed here" } : {}),
    exempt: (n) => ctx.exists(`src/bin/${n}.rs`) || ctx.exists(`src/bin/${n}/main.rs`),
    documented: (md) => collect(md, /\bcargo\s+run\b[^\n]*?\s--bin[ =]([A-Za-z0-9_-]+)/g),
    invokes: (n) => new RegExp(`\\bcargo\\s+(?:run\\s+(?:[^\\n]*?\\s)?--bin[ =]${escapeRe(n)}|${escapeRe(n)})(?![\\w:.-])`),
    display: (n) => `cargo run --bin ${n}`,
  };
}

function cargoLock(ctx: EcoCtx): LockPlan | null {
  const cargo = ctx.read("Cargo.toml");
  if (cargo === null) return null;
  const lockText = ctx.read("Cargo.lock");
  if (lockText === null) return { id: "cargo", manifest: "Cargo.toml", lockfile: null, unlocked: [] };
  const declared = new Set<string>();
  for (const s of tomlSections(cargo)) {
    // [workspace.dependencies] is deliberately skipped: an entry no member uses
    // is not resolved, so its absence from Cargo.lock is not a fault.
    if (/^(?:target\..+\.)?(?:dev-|build-)?dependencies$/.test(s.header)) {
      for (const line of s.body.split("\n")) {
        const m = /^\s*(?:"([^"]+)"|([A-Za-z0-9_.-]+))\s*=\s*(.*)$/.exec(line);
        const key = m?.[1] ?? m?.[2];
        if (key === undefined) continue;
        const renamed = /\bpackage\s*=\s*"([^"]+)"/.exec(m?.[3] ?? "");
        declared.add(renamed?.[1] ?? key.split(".")[0] ?? key);
      }
    } else {
      const sub = /^(?:target\..+\.)?(?:dev-|build-)?dependencies\.([A-Za-z0-9_-]+)$/.exec(s.header);
      if (sub?.[1] !== undefined) declared.add(tomlString(s.body, "package") ?? sub[1]);
    }
  }
  const locked = new Set<string>();
  for (const m of lockText.matchAll(/^name\s*=\s*"([^"]+)"/gm)) if (m[1] !== undefined) locked.add(m[1]);
  return { id: "cargo", manifest: "Cargo.toml", lockfile: "Cargo.lock", unlocked: [...declared].filter((d) => !locked.has(d)) };
}

/* ---------------------------------------------------------------------- Go */

function goLock(ctx: EcoCtx): LockPlan | null {
  const mod = ctx.read("go.mod");
  if (mod === null) return null;
  const sum = ctx.read("go.sum");
  // A module with no dependencies has no go.sum, and that is correct.
  if (sum === null) return { id: "go", manifest: "go.mod", lockfile: null, unlocked: [] };
  const text = mod.replace(/\/\/.*$/gm, "");
  const required = new Set<string>();
  const replaced = new Set<string>();
  const block = (kw: string): void => {
    for (const m of text.matchAll(new RegExp(`^\\s*${kw}\\s*\\(([\\s\\S]*?)\\)`, "gm"))) {
      for (const line of (m[1] ?? "").split("\n")) {
        const first = line.trim().split(/\s+/)[0];
        if (first !== undefined && first !== "") (kw === "require" ? required : replaced).add(first);
      }
    }
    for (const m of text.matchAll(new RegExp(`^\\s*${kw}\\s+([^\\s(]+)`, "gm"))) {
      if (m[1] !== undefined) (kw === "require" ? required : replaced).add(m[1]);
    }
  };
  block("require");
  block("replace");
  const locked = new Set<string>();
  for (const line of sum.split("\n")) {
    const first = line.trim().split(/\s+/)[0];
    if (first !== undefined && first !== "") locked.add(first);
  }
  // A replaced module is fetched, or read from disk, under another path.
  return { id: "go", manifest: "go.mod", lockfile: "go.sum", unlocked: [...required].filter((r) => !replaced.has(r) && !locked.has(r)) };
}

/* -------------------------------------------------------------------- Ruby */

function rubyLock(ctx: EcoCtx): LockPlan | null {
  const gemfile = ctx.read("Gemfile");
  if (gemfile === null) return null;
  const lock = ctx.read("Gemfile.lock");
  if (lock === null) return { id: "ruby", manifest: "Gemfile", lockfile: null, unlocked: [] };
  const declared = new Set<string>();
  for (const m of gemfile.matchAll(/^\s*gem\s+["']([^"']+)["']/gm)) if (m[1] !== undefined) declared.add(m[1]);
  const locked = new Set<string>();
  // Resolved gems sit at four spaces; their own requirements at six.
  for (const m of lock.matchAll(/^ {4}(\S+) \(/gm)) if (m[1] !== undefined) locked.add(m[1]);
  return { id: "ruby", manifest: "Gemfile", lockfile: "Gemfile.lock", unlocked: [...declared].filter((d) => !locked.has(d)) };
}

/** Rakefile tasks, namespaced the way `rake` prints them. */
function rakeTasks(text: string): { defs: Map<string, { body: string; refs: string[] }>; external: boolean } {
  const defs = new Map<string, { body: string; refs: string[] }>();
  const lines = text.split(/\r?\n/);
  const ns: { indent: number; name: string }[] = [];
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i] ?? "";
    const nsm = /^(\s*)namespace\s+:?["']?([\w-]+)["']?\s+do\b/.exec(line);
    if (nsm !== null) {
      ns.push({ indent: (nsm[1] ?? "").length, name: nsm[2] ?? "" });
      continue;
    }
    const endm = /^(\s*)end\b/.exec(line);
    if (endm !== null && ns.length > 0 && (endm[1] ?? "").length === ns[ns.length - 1]?.indent) {
      ns.pop();
      continue;
    }
    const t = /^(\s*)task\s+(?::([\w:-]+)|["']([^"']+)["']|([\w:-]+):)\s*(.*)$/.exec(line);
    if (t === null) continue;
    const indent = (t[1] ?? "").length;
    const local = t[2] ?? t[3] ?? t[4] ?? "";
    const prefix = ns.map((n) => n.name).join(":");
    const full = prefix === "" ? local : `${prefix}:${local}`;
    const header = (t[5] ?? "").replace(/\bdo\b.*$/, "");
    const refs = (header.match(/[A-Za-z_][\w:-]*/g) ?? []).flatMap((r) => (prefix === "" ? [r] : [`${prefix}:${r}`, r]));
    const body: string[] = [];
    if (/\bdo\b/.test(t[5] ?? "")) {
      for (let j = i + 1; j < lines.length; j++) {
        const l = lines[j] ?? "";
        if (new RegExp(`^ {${indent}}end\\b`).test(l)) break;
        body.push(l);
      }
    }
    defs.set(full, { body: body.join("\n"), refs });
  }
  const external = /load_tasks|^\s*(?:import|load)\s|require\s+["'][^"']*(?:tasks|rake)|Rake::\w*Task|RakeTask|gem_tasks/m.test(text);
  return { defs, external };
}

function rakeSource(ctx: EcoCtx): ScriptSource | null {
  const rakefile = ["Rakefile", "rakefile", "Rakefile.rb"].find((f) => ctx.read(f) !== null);
  if (rakefile === undefined) return null;
  const { defs, external } = rakeTasks(ctx.read(rakefile) ?? "");
  const enumerable = !external && !ctx.exists("lib/tasks");
  return {
    id: "rake",
    manifest: rakefile,
    scripts: inlineRefs(defs),
    judgeMissing: enumerable,
    ...(enumerable ? {} : { why: "the Rakefile loads tasks from elsewhere (Rails, a gem, lib/tasks), so its tasks cannot be listed from files" }),
    exempt: () => false,
    documented: (md) => collect(md, /\b(?:bundle\s+exec\s+)?rake\s+([A-Za-z][\w:-]*)(?=\s|$|\[|[;&|])/gm),
    invokes: (n) => new RegExp(`\\b(?:rake|rails)\\s+${escapeRe(n)}(?![\\w:.-])`),
    display: (n) => `rake ${n}`,
  };
}

/* --------------------------------------------------------------------- PHP */

function composerScripts(ctx: EcoCtx): ScriptSource | null {
  const json = asRecord(tryJson(ctx.read("composer.json")));
  if (json === null) return null;
  const raw = asRecord(json["scripts"]) ?? {};
  const defs = new Map<string, { body: string; refs: string[] }>();
  for (const [name, v] of Object.entries(raw)) {
    const cmds = typeof v === "string" ? [v] : Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : [];
    const refs = cmds.flatMap((c) => [...c.matchAll(/(?:^|\s)@([A-Za-z0-9_:-]+)/g)].map((m) => m[1] ?? ""));
    defs.set(name, { body: cmds.join("\n"), refs });
  }
  return {
    id: "composer",
    manifest: "composer.json",
    scripts: inlineRefs(defs),
    judgeMissing: true,
    exempt: () => false,
    documented: (md) => collect(md, /\bcomposer\s+run(?:-script)?\s+([A-Za-z0-9][A-Za-z0-9_:.-]*)/g),
    invokes: (n) => new RegExp(`\\bcomposer\\s+(?:run|run-script)\\s+${escapeRe(n)}(?![\\w:.-])`),
    display: (n) => `composer run ${n}`,
  };
}

function composerLock(ctx: EcoCtx): LockPlan | null {
  const json = asRecord(tryJson(ctx.read("composer.json")));
  if (json === null) return null;
  const lockText = ctx.read("composer.lock");
  if (lockText === null) return { id: "composer", manifest: "composer.json", lockfile: null, unlocked: [] };
  const lock = asRecord(tryJson(lockText));
  if (lock === null) return { id: "composer", manifest: "composer.json", lockfile: "composer.lock", unlocked: [] };
  const names = (k: string): string[] =>
    (Array.isArray(lock[k]) ? (lock[k] as unknown[]) : []).flatMap((p) => {
      const n = asRecord(p)?.["name"];
      return typeof n === "string" ? [n.toLowerCase()] : [];
    });
  const locked = new Set([...names("packages"), ...names("packages-dev")]);
  // `php`, `ext-*` and `lib-*` are platform requirements, which are never locked.
  const declared = [...Object.keys(asRecord(json["require"]) ?? {}), ...Object.keys(asRecord(json["require-dev"]) ?? {})].filter((n) => n.includes("/"));
  return { id: "composer", manifest: "composer.json", lockfile: "composer.lock", unlocked: declared.filter((d) => !locked.has(d.toLowerCase())) };
}

/* ------------------------------------------------------------------ Elixir */

function mixSource(ctx: EcoCtx): ScriptSource | null {
  const mix = ctx.read("mix.exs");
  if (mix === null) return null;
  const defs = new Map<string, { body: string; refs: string[] }>();
  const block = /\bdefp?\s+aliases\b[^\n]*\bdo\b([\s\S]*?)\n\s*end\b/.exec(mix)?.[1] ?? "";
  for (const m of block.matchAll(/(?:^|[\s,[])(?:"([\w.:-]+)"|([A-Za-z_][\w]*)):\s*(\[[^\]]*\]|"[^"]*")/g)) {
    const name = m[1] ?? m[2];
    if (name === undefined) continue;
    const body = m[3] ?? "";
    defs.set(name, { body, refs: [...body.matchAll(/"([\w.:-]+)/g)].map((r) => r[1] ?? "") });
  }
  return {
    id: "mix",
    manifest: "mix.exs",
    scripts: inlineRefs(defs),
    // `mix test`, `mix deps.get` and `mix phx.server` exist without being defined
    // anywhere in the repo, so a name missing from the aliases proves nothing.
    judgeMissing: false,
    why: "mix carries built-in tasks that no file lists, so a documented task missing from the aliases is not evidence",
    exempt: () => true,
    documented: () => [],
    invokes: (n) => new RegExp(`\\bmix\\s+${escapeRe(n)}(?![\\w:.-])`),
    display: (n) => `mix ${n}`,
  };
}

function mixLock(ctx: EcoCtx): LockPlan | null {
  const mix = ctx.read("mix.exs");
  if (mix === null) return null;
  const lockText = ctx.read("mix.lock");
  if (lockText === null) return { id: "mix", manifest: "mix.exs", lockfile: null, unlocked: [] };
  const declared: string[] = [];
  for (const m of mix.matchAll(/\{:(\w+)\s*,([^{}]*)/g)) {
    // Path and umbrella dependencies are never written to mix.lock.
    if (m[1] !== undefined && !/\b(?:path|in_umbrella)\s*:/.test(m[2] ?? "")) declared.push(m[1]);
  }
  const locked = new Set([...lockText.matchAll(/"([\w]+)":\s*\{/g)].map((m) => m[1] ?? ""));
  return { id: "mix", manifest: "mix.exs", lockfile: "mix.lock", unlocked: declared.filter((d) => !locked.has(d)) };
}

/* ---------------------------------------------------------- Gradle and Maven */

function jvmSource(ctx: EcoCtx): ScriptSource | null {
  const manifest = ["build.gradle", "build.gradle.kts", "pom.xml"].find((f) => ctx.exists(f));
  if (manifest === undefined) return null;
  return {
    id: manifest === "pom.xml" ? "maven" : "gradle",
    manifest,
    scripts: null,
    why: `${manifest === "pom.xml" ? "Maven" : "Gradle"} tasks come from plugins and build logic, so they cannot be listed without running the build`,
    judgeMissing: false,
    exempt: () => true,
    documented: () => [],
    invokes: () => /(?!)/,
    display: (n) => n,
  };
}

function gradleLock(ctx: EcoCtx): LockPlan | null {
  const manifest = ["build.gradle", "build.gradle.kts"].find((f) => ctx.read(f) !== null);
  if (manifest === undefined) return null;
  const lock = ctx.read("gradle.lockfile");
  if (lock === null) return { id: "gradle", manifest, lockfile: null, unlocked: [] };
  const locked = new Set<string>();
  for (const line of lock.split("\n")) {
    const m = /^([^:#\s]+:[^:\s=]+):/.exec(line.trim());
    if (m?.[1] !== undefined) locked.add(m[1]);
  }
  const declared = new Set<string>();
  for (const line of (ctx.read(manifest) ?? "").split("\n")) {
    if (/platform\s*\(/.test(line)) continue;
    if (!/^\s*(?:\w*[Ii]mplementation|api|\w*Api|compileOnly|runtimeOnly|annotationProcessor|kapt|compile|runtime)\b/.test(line)) continue;
    for (const m of line.matchAll(/["']([\w.-]+:[\w.-]+)(?::[^"']*)?["']/g)) if (m[1] !== undefined) declared.add(m[1]);
  }
  return { id: "gradle", manifest, lockfile: "gradle.lockfile", unlocked: [...declared].filter((d) => !locked.has(d)) };
}

/* ------------------------------------------------------------------- .NET */

function dotnetLocks(ctx: EcoCtx): readonly LockPlan[] {
  const out: LockPlan[] = [];
  for (const proj of ctx.files.filter((f) => /\.csproj$/.test(f))) {
    const text = ctx.read(proj);
    if (text === null) continue;
    const dir = proj.includes("/") ? proj.slice(0, proj.lastIndexOf("/") + 1) : "";
    const lockPath = `${dir}packages.lock.json`;
    const lock = ctx.read(lockPath);
    if (lock === null) {
      out.push({ id: "dotnet", manifest: proj, lockfile: null, unlocked: [] });
      continue;
    }
    const json = asRecord(tryJson(lock));
    const locked = new Set<string>();
    for (const tfm of Object.values(asRecord(json?.["dependencies"]) ?? {})) {
      for (const n of Object.keys(asRecord(tfm) ?? {})) locked.add(n.toLowerCase());
    }
    const declared = [...text.matchAll(/<PackageReference\s+(?:[^>]*\s)?Include="([^"]+)"/g)].map((m) => m[1] ?? "");
    out.push({ id: "dotnet", manifest: proj, lockfile: lockPath, unlocked: json === null ? [] : declared.filter((d) => !locked.has(d.toLowerCase())) });
  }
  return out;
}

/* ------------------------------------------- JavaScript, other package managers */

function jsOtherLock(ctx: EcoCtx): LockPlan | null {
  if (ctx.exists("package-lock.json")) return null; // the npm reader owns this case
  const pkg = asRecord(tryJson(ctx.read("package.json")));
  if (pkg === null) return null;
  const lockfile = ["yarn.lock", "pnpm-lock.yaml", "bun.lock"].find((f) => ctx.read(f) !== null);
  if (lockfile === undefined) return null;
  const lock = ctx.read(lockfile) ?? "";
  const declared = Object.entries({
    ...(asRecord(pkg["dependencies"]) ?? {}),
    ...(asRecord(pkg["devDependencies"]) ?? {}),
  }).filter(([, v]) => typeof v === "string" && !/^(?:workspace|file|link|portal):/.test(v));
  const carried = (name: string): boolean => {
    const n = escapeRe(name);
    if (lockfile === "yarn.lock") return new RegExp(`^"?${n}@`, "m").test(lock);
    if (lockfile === "pnpm-lock.yaml") return new RegExp(`(?:^|[\\s'"/])${n}[@:]`, "m").test(lock);
    return new RegExp(`"${n}(?:@[^"]*)?"\\s*:|"${n}@`).test(lock);
  };
  return { id: "js", manifest: "package.json", lockfile, unlocked: declared.map(([k]) => k).filter((k) => !carried(k)) };
}

/* -------------------------------------------------------- Makefile and justfile */

function makeSource(ctx: EcoCtx): ScriptSource | null {
  const file = ["Makefile", "makefile", "GNUmakefile"].find((f) => ctx.read(f) !== null);
  if (file === undefined) return null;
  const text = ctx.read(file) ?? "";
  const defs = new Map<string, { body: string; refs: string[] }>();
  let current: string[] = [];
  for (const line of text.split(/\r?\n/)) {
    if (/^\t/.test(line)) {
      for (const t of current) {
        const d = defs.get(t);
        if (d !== undefined) d.body += `${d.body === "" ? "" : "\n"}${line.trim().replace(/^[@+-]+/, "")}`;
      }
      continue;
    }
    if (line.trim() === "" || /^\s*#/.test(line)) continue;
    const m = /^([A-Za-z0-9_][A-Za-z0-9_./ -]*?)\s*:(?![=:])\s*([^#]*)/.exec(line);
    current = [];
    if (m?.[1] === undefined) continue;
    const refs = (m[2] ?? "").split(/\s+/).filter((r) => r !== "" && !r.startsWith("|") && !r.includes("$"));
    for (const t of m[1].split(/\s+/)) {
      if (t === "" || t.includes("$") || t.includes("%")) continue;
      const prior = defs.get(t);
      defs.set(t, { body: prior?.body ?? "", refs: [...(prior?.refs ?? []), ...refs] });
      current.push(t);
    }
  }
  const external = /^\s*-?include\s/m.test(text);
  return {
    id: "make",
    manifest: file,
    scripts: inlineRefs(defs),
    // Included makefiles add targets this does not open.
    judgeMissing: !external,
    ...(external ? { why: `${file} includes other makefiles, so its targets cannot be listed from this file alone` } : {}),
    exempt: () => false,
    documented: (md) => {
      const names = new Set<string>();
      for (const body of fencedBodies(md)) {
        for (const m of body.matchAll(/\bmake\s+((?:-\S+\s+)*)([A-Za-z][A-Za-z0-9_./-]*)(?=\s|$|[;&|])/gm)) {
          // `make -C dir target` and `make -f file target` name a different makefile.
          if (/-[CfI]/.test(m[1] ?? "") || m[2] === undefined) continue;
          names.add(m[2]);
        }
      }
      return [...names].sort();
    },
    invokes: (n) => new RegExp(`\\bmake\\s+(?:-\\S+\\s+)*${escapeRe(n)}(?![\\w:.-])`),
    display: (n) => `make ${n}`,
  };
}

function justSource(ctx: EcoCtx): ScriptSource | null {
  const file = ["justfile", "Justfile", ".justfile"].find((f) => ctx.read(f) !== null);
  if (file === undefined) return null;
  const defs = new Map<string, { body: string; refs: string[] }>();
  let current: string | null = null;
  for (const line of (ctx.read(file) ?? "").split(/\r?\n/)) {
    if (/^\s+\S/.test(line) && current !== null) {
      const d = defs.get(current);
      if (d !== undefined) d.body += `${d.body === "" ? "" : "\n"}${line.trim().replace(/^[@-]+/, "")}`;
      continue;
    }
    if (line.trim() === "" || /^\s*#/.test(line)) continue;
    const m = /^@?([A-Za-z_][A-Za-z0-9_-]*)(?:[ \t]+[^:\n]*)?[ \t]*:(?!=)[ \t]*([^\n]*)/.exec(line);
    current = null;
    if (m?.[1] === undefined) continue;
    defs.set(m[1], { body: "", refs: (m[2] ?? "").split(/[\s&]+/).filter((r) => /^[A-Za-z_][\w-]*$/.test(r)) });
    current = m[1];
  }
  return {
    id: "just",
    manifest: file,
    scripts: inlineRefs(defs),
    judgeMissing: true,
    exempt: () => false,
    documented: (md) => collect(md, /\bjust\s+([A-Za-z_][\w-]*)(?=\s|$|[;&|])/gm),
    invokes: (n) => new RegExp(`\\bjust\\s+${escapeRe(n)}(?![\\w:.-])`),
    display: (n) => `just ${n}`,
  };
}

/* ------------------------------------------------------------------ public */

/**
 * Every non-npm place this repo defines scripts. Ecosystems that define none
 * of their own (Go, .NET) contribute only through a Makefile or justfile, which
 * is how their repos usually do it.
 */
export function ecosystemScripts(ctx: EcoCtx): readonly ScriptSource[] {
  return [pythonSource, cargoSource, composerScripts, rakeSource, mixSource, jvmSource, makeSource, justSource]
    .map((f) => f(ctx))
    .filter((s): s is ScriptSource => s !== null);
}

/** Every non-npm manifest and lockfile pair, with the dependencies the lockfile lacks. */
export function ecosystemLocks(ctx: EcoCtx): readonly LockPlan[] {
  const single = [pythonLock, cargoLock, goLock, rubyLock, composerLock, mixLock, gradleLock, jsOtherLock]
    .map((f) => f(ctx))
    .filter((p): p is LockPlan => p !== null);
  return [...single, ...dotnetLocks(ctx)];
}

/** Why no ecosystem was recognised, naming what was looked for. */
export const RECOGNISED =
  "package.json, pyproject.toml, Pipfile, Cargo.toml, go.mod, Gemfile, Rakefile, composer.json, mix.exs, build.gradle, pom.xml, a .csproj, Makefile or justfile";
