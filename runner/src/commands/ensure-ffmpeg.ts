import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { hasTool } from "../lib/recordings.js";

/**
 * `bsf media ensure-ffmpeg --dir DIR`: make the encoder the recordings need present.
 *
 * Every recording is re-encoded before it is stored (small H.264 with a
 * poster), which is what lets a reviewer watch it on the dashboard and the PR.
 * The encoder used to be one best-effort `apt-get install`; when it failed the
 * recording went up as written, often too large to keep. This tries the
 * runner's package manager three times, then a pinned static build whose
 * checksum is verified, and says plainly when neither worked.
 *
 * Does nothing when DIR holds no recording, so a change with no video pays
 * nothing.
 */

/** A pinned static build, checked by its SHA-256 before anything runs. */
export const STATIC_FFMPEG = {
  url: "https://github.com/BtbN/FFmpeg-Builds/releases/download/autobuild-2026-12-03-12-48/ffmpeg-n8.1.4-linux64-gpl-8.1.tar.xz",
  sha256: "e832b4561680cc0980dbeac8f02c6dcdb5a1a5f97ae8f9ea689df280603bc826",
} as const;

const VIDEO = /\.(webm|mp4|mov|mkv)$/i;

/** Whether a folder holds a recording anywhere below it. */
export function hasRecording(dir: string): boolean {
  if (!existsSync(dir)) return false;
  const stack = [dir];
  while (stack.length > 0) {
    const d = stack.pop()!;
    for (const name of readdirSync(d)) {
      const p = join(d, name);
      const st = statSync(p);
      if (st.isDirectory()) stack.push(p);
      else if (VIDEO.test(name)) return true;
    }
  }
  return false;
}

function sh(cmd: string, args: readonly string[], timeout = 600_000): boolean {
  return spawnSync(cmd, [...args], { stdio: "inherit", timeout }).status === 0;
}

export function ensureFfmpeg(opts: {
  readonly dirs: readonly string[];
  readonly log?: (l: string) => void;
  readonly present?: () => boolean;
}): { readonly ready: boolean; readonly how: string } {
  const log = opts.log ?? ((l: string) => process.stdout.write(`${l}\n`));
  const present = opts.present ?? (() => hasTool("ffmpeg") && hasTool("ffprobe"));
  const done = (ready: boolean, how: string) => {
    log(how);
    return { ready, how };
  };
  if (!opts.dirs.some(hasRecording)) return done(true, "no recordings to encode");
  if (present()) return done(true, "ffmpeg is already here");
  if (process.platform !== "linux") return done(false, "ffmpeg is not installed, and this runner is not Linux; recordings are kept as written");

  for (let i = 1; i <= 3; i++) {
    if (sh("sudo", ["apt-get", "update", "-qq"]) && sh("sudo", ["apt-get", "install", "-y", "-qq", "ffmpeg"]) && present()) {
      return done(true, `installed ffmpeg from the runner's packages (attempt ${i})`);
    }
  }

  const temp = join(process.env["RUNNER_TEMP"] ?? "/tmp", "bsf-ffmpeg");
  mkdirSync(temp, { recursive: true });
  const archive = join(temp, "ffmpeg.tar.xz");
  if (sh("curl", ["-fsSL", "--retry", "3", "-o", archive, STATIC_FFMPEG.url])) {
    const sum = createHash("sha256").update(readFileSync(archive)).digest("hex");
    if (sum !== STATIC_FFMPEG.sha256) return done(false, `the pinned ffmpeg build did not match its checksum (${sum}); recordings are kept as written`);
    if (sh("tar", ["-xJf", archive, "-C", temp, "--strip-components=2", "--wildcards", "*/bin/ffmpeg", "*/bin/ffprobe"]) &&
        sh("sudo", ["install", "-m", "0755", join(temp, "ffmpeg"), join(temp, "ffprobe"), "/usr/local/bin/"]) &&
        present()) {
      return done(true, "installed the pinned static ffmpeg build");
    }
  }
  return done(false, "could not install ffmpeg from the runner's packages or the pinned build; recordings are kept as written, and the PR report says so");
}
