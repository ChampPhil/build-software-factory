import { randomBytes } from "node:crypto";
import { existsSync, lstatSync, realpathSync } from "node:fs";
import { join } from "node:path";

const IMAGE = "ubuntu:24.04";
const TOOLS = "/opt/hostedtoolcache";
const COMMAND = [
  'mkdir -p "$HOME"',
  'while IFS= read -r -d "" variable; do export "$variable"; done',
  'exec /bin/bash --noprofile --norc -c "$1"',
].join("\n");

/** Build the invocation on the runner. The supplied text is only code inside the container. */
export function sandboxExec(workspace: string, command: string, env: Readonly<Record<string, string>>) {
  const root = realpathSync(workspace);
  if (/[,\r\n]/.test(root)) throw new Error("The sandbox workspace path cannot be mounted safely.");
  const name = `bsf-command-${randomBytes(12).toString("hex")}`;
  const pathname = (process.env["PATH"] ?? "").split(":")
    .filter((dir) => dir.startsWith(TOOLS + "/") || dir.startsWith("/usr/"));
  const path = [...new Set([...pathname, "/usr/local/bin", "/usr/bin", "/bin"])].join(":");
  const args = [
    "run", "--rm", "--init", "--interactive", "--name", name,
    "--cap-drop=ALL", "--security-opt=no-new-privileges",
    "--network=none", "--read-only", "--tmpfs", "/tmp:rw,nosuid,nodev,mode=1777",
    "--user", `${process.getuid?.() ?? 1000}:${process.getgid?.() ?? 1000}`,
    "--workdir", "/workspace",
    "--env", "HOME=/tmp/bsf-home", "--env", "TMPDIR=/tmp", "--env", `PATH=${path}`,
    "--mount", `type=bind,source=${root},target=/workspace`,
    "--mount", "type=bind,source=/usr,target=/usr,readonly",
  ];
  if (existsSync(TOOLS)) args.push("--mount", `type=bind,source=${TOOLS},target=${TOOLS},readonly`);
  const git = join(root, ".git");
  if (existsSync(git)) {
    if (lstatSync(git).isDirectory()) args.push("--tmpfs", "/workspace/.git:ro,nosuid,nodev,noexec");
    else args.push("--mount", "type=bind,source=/dev/null,target=/workspace/.git,readonly");
  }
  const runtimeFile = ".factory/sandbox/.runtime.env";
  if (existsSync(join(root, runtimeFile))) args.push("--mount", `type=bind,source=/dev/null,target=/workspace/${runtimeFile},readonly`);
  args.push("--entrypoint", "/bin/bash", IMAGE, "--noprofile", "--norc", "-ec", COMMAND, "sandbox", command);
  const stdin = Object.entries(env)
    .filter(([key, value]) => /^[A-Za-z_][A-Za-z0-9_]*$/.test(key) && !value.includes("\0"))
    .map(([key, value]) => `${key}=${value}\0`).join("");
  return { name, args, stdin };
}
