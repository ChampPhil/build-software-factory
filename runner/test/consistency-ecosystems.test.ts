import { describe, it, expect, afterEach } from "vitest";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { checkConsistencyOutcomes, type ConsistencyFinding } from "../src/commands/consistency.js";
import type { CheckOutcome } from "../src/lib/applicability.js";

const made: string[] = [];
afterEach(() => {
  for (const d of made.splice(0)) rmSync(d, { recursive: true, force: true });
});

/** A real directory on disk, so the adapters read files the way they do in a repo. */
function run(files: Record<string, string>): readonly CheckOutcome<ConsistencyFinding>[] {
  const root = mkdtempSync(join(tmpdir(), "bsf-eco-"));
  made.push(root);
  for (const [p, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, p)), { recursive: true });
    writeFileSync(join(root, p), text);
  }
  return checkConsistencyOutcomes({ root, files: Object.keys(files) });
}

const outcomeOf = (o: readonly CheckOutcome<ConsistencyFinding>[], check: ConsistencyFinding["check"]) => {
  const hit = o.find((x) => x.check === check);
  if (hit === undefined) throw new Error(`no outcome for ${check}`);
  return hit;
};
const findingsOf = (o: readonly CheckOutcome<ConsistencyFinding>[], check: ConsistencyFinding["check"]) => {
  const hit = outcomeOf(o, check);
  return hit.state === "findings" ? hit.findings : [];
};

const RUNBOOK = (cmd: string) => `# Runbook\n\nVerify with:\n\n\`\`\`\n${cmd}\n\`\`\`\n`;

describe("a repo with no recognised ecosystem", () => {
  it("says not applicable for all three checks, and finds nothing", () => {
    const o = run({ "README.md": "```sh\nrun-it build\n```\n", "context/runbook.md": RUNBOOK("run-it build"), "notes.txt": "x" });
    for (const c of ["documented_script_missing", "dependency_unlocked", "runbook_command_touches_state"] as const) {
      expect(outcomeOf(o, c).state).toBe("not_applicable");
    }
  });
});

describe("Python (poetry)", () => {
  const pyproject = `[tool.poetry]
name = "app"

[tool.poetry.dependencies]
python = "^3.11"
requests = "^2"
Flask-Cors = "^4"

[tool.poetry.group.dev.dependencies]
pytest = "^8"

[tool.poetry.scripts]
serve = "app.main:run"
`;
  const lock = `[[package]]\nname = "requests"\nversion = "2.0"\n\n[[package]]\nname = "pytest"\nversion = "8"\n`;

  it("flags a documented script the project does not define, but not a tool a dependency provides", () => {
    const o = run({
      "pyproject.toml": pyproject,
      "poetry.lock": lock,
      "README.md": "```sh\npoetry run serve\npoetry run migrate\npoetry run pytest\n```\n",
    });
    const f = findingsOf(o, "documented_script_missing");
    expect(f).toHaveLength(1);
    expect(f[0]?.detail).toContain("migrate");
    expect(f[0]?.between).toEqual(["README.md", "pyproject.toml"]);
  });

  it("flags a dependency the lockfile lacks, with names normalised", () => {
    const o = run({ "pyproject.toml": pyproject, "poetry.lock": lock, "README.md": "x" });
    const f = findingsOf(o, "dependency_unlocked");
    expect(f.map((x) => x.detail).join("\n")).toContain("flask-cors");
    expect(f).toHaveLength(1);
    expect(f[0]?.between).toEqual(["pyproject.toml", "poetry.lock"]);
  });

  it("reads uv.lock for [project] dependencies", () => {
    const o = run({
      "pyproject.toml": `[project]\nname = "a"\ndependencies = [\n  "httpx>=0.27",\n  "rich",\n]\n`,
      "uv.lock": `[[package]]\nname = "httpx"\n`,
    });
    const f = findingsOf(o, "dependency_unlocked");
    expect(f).toHaveLength(1);
    expect(f[0]?.detail).toContain("rich");
  });

  it("flags a runbook command whose script migrates a database, via a Makefile", () => {
    const o = run({
      "pyproject.toml": pyproject,
      "Makefile": "build:\n\talembic upgrade head\n\tpython -m build\n",
      "context/runbook.md": RUNBOOK("make build"),
    });
    const f = findingsOf(o, "runbook_command_touches_state");
    expect(f).toHaveLength(1);
    expect(f[0]?.between).toEqual(["context/runbook.md", "Makefile"]);
  });
});

describe("Rust", () => {
  const cargo = `[package]
name = "tool"
version = "0.1.0"

[[bin]]
name = "tool-admin"
path = "src/admin.rs"

[dependencies]
serde = "1"
tokio = { version = "1", features = ["full"] }
rand_core = { package = "rand_core", version = "0.6" }

[dev-dependencies]
insta = "1"
`;
  const lock = `[[package]]\nname = "serde"\n\n[[package]]\nname = "tokio"\n\n[[package]]\nname = "rand_core"\n`;

  it("compares documented --bin names with [[bin]] and the package name", () => {
    const o = run({
      "Cargo.toml": cargo,
      "Cargo.lock": lock,
      "README.md": "```sh\ncargo run --bin tool-admin\ncargo run --bin tool\ncargo run --bin ghost\n```\n",
    });
    const f = findingsOf(o, "documented_script_missing");
    expect(f).toHaveLength(1);
    expect(f[0]?.detail).toContain("ghost");
  });

  it("flags a dev-dependency missing from Cargo.lock", () => {
    const o = run({ "Cargo.toml": cargo, "Cargo.lock": lock, "README.md": "x" });
    const f = findingsOf(o, "dependency_unlocked");
    expect(f).toHaveLength(1);
    expect(f[0]?.detail).toContain("insta");
  });

  it("is not applicable without a lockfile rather than reporting every dependency", () => {
    const o = run({ "Cargo.toml": cargo, "README.md": "x" });
    expect(outcomeOf(o, "dependency_unlocked").state).toBe("not_applicable");
  });
});

describe("Go", () => {
  const mod = `module example.com/app

go 1.22

require (
\tgithub.com/spf13/cobra v1.8.0
\tgithub.com/local/thing v0.0.0 // indirect
\tgolang.org/x/text v0.14.0
)

replace github.com/local/thing => ../thing
`;
  it("compares go.mod requirements with go.sum, skipping replaced modules", () => {
    const o = run({
      "go.mod": mod,
      "go.sum": "github.com/spf13/cobra v1.8.0 h1:abc=\ngithub.com/spf13/cobra v1.8.0/go.mod h1:def=\n",
      "README.md": "x",
    });
    const f = findingsOf(o, "dependency_unlocked");
    expect(f).toHaveLength(1);
    expect(f[0]?.detail).toContain("golang.org/x/text");
    expect(f[0]?.between).toEqual(["go.mod", "go.sum"]);
  });

  it("reads Go's scripts from the Makefile it uses, and has none of its own", () => {
    const o = run({
      "go.mod": mod,
      "go.sum": "github.com/spf13/cobra v1.8.0 h1:abc=\n",
      "Makefile": "test:\n\tgo test ./...\n",
      "README.md": "```sh\nmake test\nmake release\n```\n",
    });
    const f = findingsOf(o, "documented_script_missing");
    expect(f).toHaveLength(1);
    expect(f[0]?.detail).toContain("make release");
  });
});

describe("Ruby", () => {
  const gemfile = `source "https://rubygems.org"\ngem "rails"\ngem 'puma'\ngem "nokogiri", require: false\n`;
  const lock = `GEM\n  remote: https://rubygems.org/\n  specs:\n    rails (7.1.0)\n      actionpack (= 7.1.0)\n    puma (6.0.0)\n`;

  it("flags a Gemfile gem absent from Gemfile.lock, ignoring six-space requirements", () => {
    const o = run({ Gemfile: gemfile, "Gemfile.lock": lock, "README.md": "x" });
    const f = findingsOf(o, "dependency_unlocked");
    expect(f).toHaveLength(1);
    expect(f[0]?.detail).toContain("nokogiri");
  });

  it("reads namespaced Rakefile tasks", () => {
    const rake = `namespace :db do\n  task :seed do\n    puts "x"\n  end\nend\n\ntask :build do\nend\n`;
    const o = run({
      Rakefile: rake,
      "README.md": "```sh\nrake db:seed\nrake build\nrake deploy\n```\n",
    });
    const f = findingsOf(o, "documented_script_missing");
    expect(f).toHaveLength(1);
    expect(f[0]?.detail).toContain("rake deploy");
  });

  it("will not judge a Rails Rakefile, whose tasks no file lists", () => {
    const o = run({
      Rakefile: `require_relative "config/application"\nRails.application.load_tasks\n`,
      "README.md": "```sh\nrake db:migrate\n```\n",
    });
    expect(outcomeOf(o, "documented_script_missing").state).toBe("not_applicable");
  });
});

describe("PHP", () => {
  const composer = JSON.stringify({
    require: { php: "^8.2", "ext-json": "*", "laravel/framework": "^11", "guzzlehttp/guzzle": "^7" },
    "require-dev": { "phpunit/phpunit": "^11" },
    scripts: { test: "phpunit", build: ["@lint", "php artisan migrate --force"], lint: "phpcs" },
  });
  const lock = JSON.stringify({ packages: [{ name: "laravel/framework" }], "packages-dev": [{ name: "PHPUnit/PHPUnit" }] });

  it("flags a requirement absent from composer.lock, ignoring php and extensions", () => {
    const o = run({ "composer.json": composer, "composer.lock": lock, "README.md": "x" });
    const f = findingsOf(o, "dependency_unlocked");
    expect(f).toHaveLength(1);
    expect(f[0]?.detail).toContain("guzzlehttp/guzzle");
  });

  it("flags a documented composer script that is not defined", () => {
    const o = run({ "composer.json": composer, "README.md": "```sh\ncomposer run test\ncomposer run-script fix\n```\n" });
    const f = findingsOf(o, "documented_script_missing");
    expect(f).toHaveLength(1);
    expect(f[0]?.detail).toContain("composer run fix");
  });

  it("finds a state-changing command reached through an @script reference", () => {
    const o = run({ "composer.json": composer, "context/runbook.md": RUNBOOK("composer run build") });
    const f = findingsOf(o, "runbook_command_touches_state");
    expect(f).toHaveLength(0); // artisan migrate is not one of the recognised hazards
    const o2 = run({
      "composer.json": JSON.stringify({ scripts: { build: ["@lint", "terraform apply -auto-approve"], lint: "phpcs" } }),
      "context/runbook.md": RUNBOOK("composer run build"),
    });
    expect(findingsOf(o2, "runbook_command_touches_state")).toHaveLength(1);
  });
});

describe("other ecosystems", () => {
  it("Elixir: skips path dependencies, which mix.lock never carries", () => {
    const o = run({
      "mix.exs": `defp deps do\n  [\n    {:phoenix, "~> 1.7"},\n    {:ecto, "~> 3.0"},\n    {:shared, path: "../shared"}\n  ]\nend\n`,
      "mix.lock": `%{\n  "phoenix": {:hex, :phoenix, "1.7.0"},\n}\n`,
    });
    const f = findingsOf(o, "dependency_unlocked");
    expect(f).toHaveLength(1);
    expect(f[0]?.detail).toContain("ecto");
  });

  it("Gradle: lockfile compared; tasks reported as not enumerable", () => {
    const o = run({
      "build.gradle": `dependencies {\n  implementation 'com.google.guava:guava:33.0'\n  testImplementation("org.junit.jupiter:junit-jupiter:5.10")\n}\n`,
      "gradle.lockfile": "com.google.guava:guava:33.0=compileClasspath\n",
      "README.md": "```sh\n./gradlew build\n```\n",
    });
    const f = findingsOf(o, "dependency_unlocked");
    expect(f).toHaveLength(1);
    expect(f[0]?.detail).toContain("junit-jupiter");
    const doc = outcomeOf(o, "documented_script_missing");
    expect(doc.state).toBe("not_applicable");
  });

  it(".NET: reads packages.lock.json beside the csproj", () => {
    const o = run({
      "src/App/App.csproj": `<Project><ItemGroup><PackageReference Include="Newtonsoft.Json" Version="13.0.1" /><PackageReference Include="Serilog" Version="3" /></ItemGroup></Project>`,
      "src/App/packages.lock.json": JSON.stringify({ version: 1, dependencies: { "net8.0": { "Newtonsoft.Json": { type: "Direct" } } } }),
    });
    const f = findingsOf(o, "dependency_unlocked");
    expect(f).toHaveLength(1);
    expect(f[0]?.detail).toContain("Serilog");
  });

  it("justfile recipes are read", () => {
    const o = run({ justfile: "test:\n  cargo test\n\nci: test\n  echo ok\n", "README.md": "```sh\njust test\njust nope\n```\n" });
    const f = findingsOf(o, "documented_script_missing");
    expect(f).toHaveLength(1);
    expect(f[0]?.detail).toContain("just nope");
  });
});

describe("npm repos with other lockfiles", () => {
  it("compares package.json with yarn.lock", () => {
    const o = run({
      "package.json": JSON.stringify({ dependencies: { left: "1", right: "1" } }),
      "yarn.lock": `left@^1:\n  version "1.0.0"\n`,
      "README.md": "x",
    });
    const f = findingsOf(o, "dependency_unlocked");
    expect(f).toHaveLength(1);
    expect(f[0]?.detail).toContain("right");
  });

  it("still says not applicable with no lockfile at all", () => {
    const o = run({ "package.json": JSON.stringify({ dependencies: { left: "1" } }), "README.md": "x" });
    expect(outcomeOf(o, "dependency_unlocked").state).toBe("not_applicable");
  });
});
