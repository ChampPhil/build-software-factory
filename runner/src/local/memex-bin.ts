import { createHash } from "node:crypto";
import { spawn } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, readdirSync, renameSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";

export const MEMEX_VERSION = "0.36.0";

export interface MemexAsset {
  readonly platform: NodeJS.Platform;
  readonly arch: string;
  readonly file: string;
  readonly sha256: string;
}

export const MEMEX_ASSETS: readonly MemexAsset[] = [
  { platform: "win32", arch: "x64", file: "memex-0.36.0-windows-x86_64.zip", sha256: "f834c651c27f5b4d0a17ba36d791841c262986c4f04cd7b3cf89bf83b74d5afe" },
  { platform: "linux", arch: "x64", file: "memex-0.36.0-linux-x86_64.tar.gz", sha256: "eafa2d1f215ba3a1c1dafd9bf16eb10f46a4fd7c66c2f9f4b34c20f756a70876" },
  { platform: "linux", arch: "arm64", file: "memex-0.36.0-linux-arm64.tar.gz", sha256: "43a99dd163cbf1fcabd0060c183d13f2915bc00aa0d9deeae0488f2cf84eb78a" },
  { platform: "darwin", arch: "arm64", file: "memex-0.36.0-macos-arm64.tar.gz", sha256: "ee917b059e7a6779ad92026126defb0c6bfccbf2e41f3cddd6325b8438bc82b7" },
];

export function memexAsset(platform: NodeJS.Platform, arch: string): MemexAsset | null {
  return MEMEX_ASSETS.find((a) => a.platform === platform && a.arch === arch) ?? null;
}

function runCmd(bin: string, args: readonly string[]): Promise<{ code: number; stdout: string }> {
  return new Promise((resolve) => {
    const child = spawn(bin, [...args], { stdio: ["ignore", "pipe", "ignore"] });
    let stdout = "";
    child.stdout.on("data", (d: Buffer) => { stdout += d.toString("utf8"); });
    child.on("close", (code) => resolve({ code: code ?? 1, stdout }));
    child.on("error", () => resolve({ code: 1, stdout }));
  });
}

async function memexVersionOk(binary: string): Promise<boolean> {
  if (!existsSync(binary)) return false;
  const r = await runCmd(binary, ["--version"]);
  return r.code === 0 && r.stdout.includes(MEMEX_VERSION);
}

function findBinary(dir: string): string | null {
  const target = process.platform === "win32" ? "memex.exe" : "memex";
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, e.name);
    if (e.isDirectory()) { const nested = findBinary(full); if (nested) return nested; }
    else if (e.name.toLowerCase() === target) return full;
  }
  return null;
}

export async function ensureMemex(home = homedir()): Promise<string> {
  const dir = join(home, ".config", "bsf", "memex", MEMEX_VERSION);
  const binary = join(dir, process.platform === "win32" ? "memex.exe" : "memex");
  if (await memexVersionOk(binary)) return binary;
  const asset = memexAsset(process.platform, process.arch);
  if (!asset) throw new Error(`memex ${MEMEX_VERSION} has no prebuilt binary for ${process.platform}/${process.arch}`);
  mkdirSync(dir, { recursive: true });
  const archive = join(tmpdir(), asset.file);
  const response = await fetch(`https://github.com/nicosuave/memex/releases/download/v${MEMEX_VERSION}/${asset.file}`);
  if (!response.ok) throw new Error(`memex download failed: HTTP ${response.status}`);
  const bytes = Buffer.from(await response.arrayBuffer());
  const digest = createHash("sha256").update(bytes).digest("hex");
  if (digest !== asset.sha256) throw new Error(`memex sha256 mismatch: got ${digest}, expected ${asset.sha256}`);
  writeFileSync(archive, bytes);
  await runCmd("tar", ["-xf", archive, "-C", dir]);
  const found = findBinary(dir);
  if (!found) throw new Error(`memex archive unpacked but no binary found in ${dir}`);
  if (found !== binary) renameSync(found, binary);
  if (process.platform !== "win32") chmodSync(binary, 0o755);
  if (!(await memexVersionOk(binary))) throw new Error(`memex binary at ${binary} failed --version`);
  return binary;
}
