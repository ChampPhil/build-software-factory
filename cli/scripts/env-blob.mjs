#!/usr/bin/env node
/**
 * Turn local env files into the clean text saved as GitHub secret FACTORY_SANDBOX_ENV.
 *
 * GitHub masks every line of a secret wherever that line appears in later job
 * logs or outputs. Raw .env files often contain comment lines, divider lines,
 * or bare `#`, which would cause GitHub to redact `#` across all logs. This
 * helper keeps only valid `NAME=value` setting lines (including multi-line
 * quoted values) and drops comments, blanks, and excluded keys.
 *
 * Usage (CLI):
 *   node env-blob.mjs [--exclude K1,K2] <file1> [file2 ...]
 */
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

/**
 * Whether a value opens a single or double quote without closing it on the same line.
 */
function opensQuote(value) {
  const quote = value[0];
  if (quote !== '"' && quote !== "'") return false;
  return value.indexOf(quote, 1) === -1;
}

/**
 * Build the cleaned text to save as FACTORY_SANDBOX_ENV.
 *
 * @param {string[]} files - Contents of each env file, shallowest first.
 * @param {Set<string>} [exclude] - Variable names to omit (e.g. production keys).
 * @returns {string}
 */
export function cleanEnvBlob(files, exclude = new Set()) {
  const kept = [];
  for (const text of files) {
    const lines = text.split(/\r?\n/);
    for (let i = 0; i < lines.length; i += 1) {
      const line = lines[i];
      const trimmed = line.trim();
      if (trimmed === "" || trimmed.startsWith("#")) continue;
      const match = /^(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=(.*)$/.exec(trimmed);
      if (match === null) continue;
      const key = match[1];
      const value = match[2].trimStart();
      const block = [line];
      while (opensQuote(value) && i + 1 < lines.length) {
        i += 1;
        block.push(lines[i]);
        if (lines[i].indexOf(value[0]) !== -1) break;
      }
      if (!exclude.has(key)) kept.push(...block);
    }
  }
  return kept.length === 0 ? "" : `${kept.join("\n")}\n`;
}

if (process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const argv = process.argv.slice(2);
  if (argv.length === 0 || argv.includes("--help") || argv.includes("-h")) {
    process.stdout.write(
      "usage: npx build-software-factory env-blob [--exclude K1,K2] <env-file> [env-file ...]\n" +
        "Strips comments, blank lines, and excluded keys from .env files for safe FACTORY_SANDBOX_ENV upload.\n",
    );
    process.exit(0);
  }
  const exclude = new Set();
  const files = [];
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === "--exclude" && argv[i + 1] !== undefined) {
      for (const k of argv[i + 1].split(",").map((s) => s.trim()).filter(Boolean)) exclude.add(k);
      i += 1;
    } else {
      files.push(readFileSync(argv[i], "utf8"));
    }
  }
  process.stdout.write(cleanEnvBlob(files, exclude));
}
