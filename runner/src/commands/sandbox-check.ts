import { existsSync, readFileSync } from "node:fs";
import { bootProblems, staticRecipeProblems, waysWithoutStart } from "./boot-checks.js";
import { pastedSecrets } from "../lib/placeholders.js";
import { loadManifest, loadManifestAt, parseDotenv } from "./sandbox.js";

/** What checking a sandbox manifest found. */
export interface SandboxCheck {
  /** True when the manifest is valid and passes every pre-flight check. */
  readonly ok: boolean;
  /** The sandbox tier, when the manifest could be read. */
  readonly tier?: string;
  /** One sentence per problem. */
  readonly problems: readonly string[];
  /** Things worth knowing that do not fail the check. */
  readonly notes?: readonly string[];
}

/**
 * Check a sandbox manifest the way the factory will before it boots it.
 *
 * `bsf sandbox check` and `bsf check` both run this, so the agent that writes
 * a manifest finds out in its own turn what would otherwise cost a whole
 * boot round.
 *
 * @param opts.file - the manifest; the one in the checkout when omitted
 * @param opts.envNames - a file of environment variable names, one per line, that exist in the sandbox
 * @param opts.workspace - the checkout the recipe is read against
 */
export function sandboxCheck(opts: { readonly file?: string | undefined; readonly envNames?: string | undefined; readonly workspace?: string | undefined } = {}): SandboxCheck {
  const workspace = opts.workspace ?? process.cwd();
  const loaded = opts.file === undefined ? loadManifest(workspace) : loadManifestAt(opts.file);
  if (loaded.kind !== "ok") {
    return { ok: false, problems: loaded.kind === "missing" ? ["there is no sandbox manifest"] : [...loaded.errors] };
  }
  const secretMap: Record<string, string> = process.env["FACTORY_SANDBOX_ENV"] ? parseDotenv(process.env["FACTORY_SANDBOX_ENV"]) : {};
  if (opts.envNames !== undefined && existsSync(opts.envNames)) {
    for (const line of readFileSync(opts.envNames, "utf8").split(/\r?\n/)) {
      const name = line.trim();
      if (/^[A-Za-z_][A-Za-z0-9_]*$/.test(name) && secretMap[name] === undefined) {
        // Placeholder non-machine-only marker so local pre-flight can verify key utilization without secret values.
        secretMap[name] = "__present_in_sandbox_env__";
      }
    }
  }
  const problems =
    Object.keys(secretMap).length > 0
      ? bootProblems(loaded.manifest, workspace, secretMap)
      : [...pastedSecrets(loaded.manifest.env), ...staticRecipeProblems(loaded.manifest, workspace), ...waysWithoutStart(loaded.manifest)];
  // The static gate runs only the checks the recipe declares. A recipe that declares none is valid (some
  // repositories have no checker), but it is said here, in the agent's own turn, not found later on a pull request.
  const notes = (loaded.manifest.static_checks ?? []).length === 0
    ? ["no static check is declared, so the static gate will check nothing on this repository. Declare the checkers the repository already uses (static_checks), or leave it empty if it has none."]
    : [];
  return { ok: problems.length === 0, tier: String(loaded.manifest.tier), problems, ...(notes.length === 0 ? {} : { notes }) };
}
