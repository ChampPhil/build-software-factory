/**
 * The languages that have a ready-made rule pack in rules/. Preflight uses them only to choose which packs to offer; a repository in another language is not refused.
 * Kept apart from preflight.mjs so a test can read it without running the checks.
 */
export const LANGUAGES = {
  typescript: { label: "TypeScript", files: ["tsconfig.json"], ext: [".ts", ".tsx", ".mts", ".cts"] },
  javascript: { label: "JavaScript", files: ["package.json"], ext: [".js", ".jsx", ".mjs", ".cjs"] },
  python: { label: "Python", files: ["pyproject.toml", "setup.py", "requirements.txt", "Pipfile"], ext: [".py"] },
  go: { label: "Go", files: ["go.mod"], ext: [".go"] },
  java: { label: "Java", files: ["pom.xml", "build.gradle", "build.gradle.kts"], ext: [".java"] },
  rust: { label: "Rust", files: ["Cargo.toml"], ext: [".rs"] },
  csharp: { label: "C#", files: [], ext: [".cs"] },
  ruby: { label: "Ruby", files: ["Gemfile"], ext: [".rb"] },
  php: { label: "PHP", files: ["composer.json"], ext: [".php"] },
  kotlin: { label: "Kotlin", files: [], ext: [".kt", ".kts"] },
  swift: { label: "Swift", files: ["Package.swift"], ext: [".swift"] },
  c: { label: "C", files: [], ext: [".c", ".h"] },
  cpp: { label: "C++", files: ["CMakeLists.txt"], ext: [".cpp", ".cc", ".cxx", ".hpp", ".hh"] },
  scala: { label: "Scala", files: ["build.sbt"], ext: [".scala"] },
  elixir: { label: "Elixir", files: ["mix.exs"], ext: [".ex", ".exs"] },
  dart: { label: "Dart", files: ["pubspec.yaml"], ext: [".dart"] },
  shell: { label: "shell", files: [], ext: [".sh", ".bash"] },
};

export const SUPPORTED_LANGUAGES_TEXT = Object.values(LANGUAGES)
  .map((l) => l.label)
  .join(", ");

// Run directly, it only says what it is; preflight.mjs is what uses the table.
if (process.argv[1] && process.argv[1].endsWith("languages.mjs") && process.argv.includes("--help")) {
  console.log("languages.mjs: the languages preflight recognises, one for every rule pack in rules/. It is a table for preflight.mjs to import and has no options of its own.");
}
