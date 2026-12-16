import { execFileSync } from "node:child_process";

/**
 * Pushes the current commit of a checkout to a branch of origin. The access token goes in as a
 * one-time header, never into the remote's address or the checkout's saved settings, and it is
 * removed from any error text before the error leaves here.
 */
export async function pushToOrigin(
  gh: { accessToken(): Promise<string | undefined> },
  dir: string,
  branch: string,
  opts: { readonly forceWithLease?: boolean } = {},
): Promise<void> {
  const force = opts.forceWithLease === false ? [] : ["--force-with-lease"];
  const args = ["push", ...force, "origin", `HEAD:refs/heads/${branch}`];
  const token = await gh.accessToken();
  if (!token) {
    execFileSync("git", args, { cwd: dir, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
    return;
  }
  try { execFileSync("git", ["config", "--local", "--unset-all", "http.https://github.com/.extraheader"], { cwd: dir, stdio: "ignore" }); } catch { /* not set */ }
  const basic = Buffer.from(`x-access-token:${token}`, "utf8").toString("base64");
  try {
    execFileSync("git", args, {
      cwd: dir,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
      env: {
        ...process.env,
        GIT_CONFIG_COUNT: "1",
        GIT_CONFIG_KEY_0: "http.https://github.com/.extraheader",
        GIT_CONFIG_VALUE_0: `AUTHORIZATION: basic ${basic}`,
      },
    });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    throw new Error(msg.replaceAll(basic, "[redacted]").replaceAll(token, "[redacted]"));
  }
}
