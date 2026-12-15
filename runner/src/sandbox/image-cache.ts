import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { minimatch } from "minimatch";
import type { SandboxRecipe } from "@bsf/shared";

function walkFiles(dir: string, root: string, out: string[] = []): string[] {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === ".git" || entry.name === "node_modules") continue;
    const full = join(dir, entry.name);
    if (entry.isDirectory()) walkFiles(full, root, out);
    else if (entry.isFile()) out.push(relative(root, full).replace(/\\/g, "/"));
  }
  return out;
}

export function computeSandboxCacheKey(repoDir: string, recipe: SandboxRecipe): string {
  const hash = createHash("sha256");
  hash.update("sandbox-cache/1\n");
  for (const cmd of recipe.setup) hash.update(`setup:${cmd}\n`);
  const patterns = recipe.cache_inputs ?? [];
  if (patterns.length > 0 && existsSync(repoDir)) {
    const allFiles = walkFiles(repoDir, repoDir).sort();
    for (const rel of allFiles) {
      if (patterns.some((p) => minimatch(rel, p, { dot: true }))) {
        const full = join(repoDir, rel);
        if (statSync(full).size <= 10 * 1024 * 1024) {
          hash.update(`file:${rel}\n`);
          hash.update(readFileSync(full));
          hash.update("\n");
        }
      }
    }
  }
  return hash.digest("hex").slice(0, 16);
}

export function sandboxImageTag(repo: string, key: string): string {
  return `ghcr.io/${repo.toLowerCase()}/bsf-sandbox:${key}`;
}

export interface ImageCacheResult {
  readonly hit: boolean;
  readonly imageTag: string | null;
  readonly reason: string;
}

export function tryPullSandboxImage(opts: {
  readonly repo: string;
  readonly repoDir: string;
  readonly recipe: SandboxRecipe;
  readonly githubToken?: string;
}): ImageCacheResult {
  if (process.platform !== "linux") return { hit: false, imageTag: null, reason: "native OS cache used outside Linux" };
  const key = computeSandboxCacheKey(opts.repoDir, opts.recipe);
  const tag = sandboxImageTag(opts.repo, key);
  if (opts.githubToken) {
    try {
      const owner = opts.repo.split("/")[0] ?? "github";
      execFileSync("docker", ["login", "ghcr.io", "-u", owner, "--password-stdin"], { input: opts.githubToken, stdio: ["pipe", "ignore", "ignore"] });
    } catch {
      return { hit: false, imageTag: null, reason: "ghcr login unavailable" };
    }
  }
  try {
    execFileSync("docker", ["pull", tag], { stdio: "ignore" });
    return { hit: true, imageTag: tag, reason: "pulled cached GHCR image" };
  } catch {
    return { hit: false, imageTag: tag, reason: "cache miss" };
  }
}
