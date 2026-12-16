import { readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import YAML from "yaml";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");

function filesUnder(dir: string, keep: (name: string) => boolean): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    if (name === "node_modules" || name === "dist" || name === ".next") continue;
    const full = join(dir, name);
    if (statSync(full).isDirectory()) out.push(...filesUnder(full, keep));
    else if (keep(name)) out.push(full);
  }
  return out;
}

function leafPaths(value: unknown, prefix: readonly string[] = []): string[][] {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return [[...prefix]];
  return Object.entries(value as Record<string, unknown>).flatMap(([k, v]) => leafPaths(v, [...prefix, k]));
}

describe("every setting the factory ships is read by something", () => {
  const sources = [
    ...filesUnder(join(ROOT, "runner", "src"), (n) => n.endsWith(".ts")),
    ...filesUnder(join(ROOT, "dashboard", "lib"), (n) => n.endsWith(".ts") || n.endsWith(".json")),
    ...filesUnder(join(ROOT, "templates", "workflows"), (n) => n.endsWith(".yml")),
  ].map((f) => readFileSync(f, "utf8"));
  const template = YAML.parse(readFileSync(join(ROOT, "templates", "definition", "factory.yaml"), "utf8")) as unknown;

  for (const path of leafPaths(template).filter((p) => p.length > 1)) {
    const dotted = path.join(".");
    it(`${dotted} is read`, () => {
      // The whole path as code reads it (`config.limits.max_attempts`, `limits?.max_attempts`) or as a setting names it.
      const whole = new RegExp(path.map((s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("\\??\\."));
      expect(sources.some((text) => whole.test(text)), `${dotted} is in the shipped settings file but nothing reads it. Remove it from the template.`).toBe(true);
    });
  }
});
