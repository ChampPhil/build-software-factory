import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { waysOf, type WayInput } from "./ways.js";

/**
 * The page that tells an agent how to use the product it is checking.
 *
 * Why this exists: the roles that use the product (the builder, the verifier, the walkthrough) are told
 * to follow `.factory/sandbox/how-to-use.md`. That file used to come from one place only: the setup agent
 * copying a template once. A repository set up another way, or by an earlier version, never had it, and
 * the roles then had no instructions at all. One of them said it could not change the app's settings,
 * when the factory had a command for exactly that.
 *
 * What it does now: when the repository has no such file, the factory writes a default one from the sandbox
 * recipe, on the runner, before any agent reads it, and keeps it out of commits. A file the repository
 * does have is never touched. The text is built from the recipe's own "ways", so it fits a web page, a
 * command line tool, a job or an API alike; nothing in it names a product or a stack.
 */

export const HOW_TO_USE_PATH = ".factory/sandbox/how-to-use.md";

const BSF = "/tmp/gh-aw/agent/bsf/bin/bsf";

/** The default page, written from the recipe. */
export function defaultHowToUse(m: WayInput): string {
  const ways = waysOf(m);
  const web = ways.some((w) => w.address !== null);
  const out: string[] = [
    "# How to use this product",
    "",
    "The factory wrote this page from the sandbox recipe, because the repository has none of its own. It is not committed.",
    "To replace it, commit your own `.factory/sandbox/how-to-use.md`; the factory then leaves that one alone.",
    "",
    "## Get to it",
    "",
  ];
  if (ways.length === 0) out.push("- The recipe names no way to use the product. Use its tests and its commands, and say so in your report.", "");
  for (const w of ways) {
    out.push(`- **${w.name}**: reach it at \`${w.reach}\`.`);
    if (w.start !== null && w.start.trim() !== "") out.push(`  - It is started with \`${w.start}\`.`);
    if (w.ready_when !== null && w.ready_when.trim() !== "") out.push(`  - It is ready when \`${w.ready_when}\` exits 0.`);
    if (w.tools.length > 0) out.push(`  - Drive it with ${w.tools.join(", ")}.`);
    out.push(`  - Proof to save: ${w.proof}.`);
  }
  if (ways.length > 0) out.push("");
  out.push(
    "- When `/tmp/gh-aw/agent/bsf/app.json` exists, the app is already running on the runner. Do not start it. Its `url` is the address to use.",
    "- The app may restart by itself after you change a file. Wait for it to answer again before you judge what you see.",
    "",
  );
  if (web) {
    out.push(
      "## Sign in",
      "",
      "- When `app.json` has a `session_file`, load it before you open a page that needs a signed-in user: `playwright-cli state-load /tmp/gh-aw/agent/bsf/session.json`.",
      "- Never type into an outside login page. Do not try to get past a CAPTCHA or a second step of sign-in.",
      "- When `session_file` is null, `sign_in_problem` says why. Pages behind sign-in cannot be checked; say so.",
      "",
      "## First check the page really loaded",
      "",
      "- The page's root element exists. It is not blank, not an error screen, and not stuck behind a login wall.",
      "- The console shows no failed loads for the app's own files, and no uncaught page error. Look at failed requests to the app's own backend even when the page hides them.",
      "- If it did not load, stop and report a sandbox problem. Do not attach a picture of a blank page.",
      "",
    );
  }
  if (m.commands.run !== null && m.commands.run.trim() !== "") {
    out.push(
      "## See another case by changing a setting",
      "",
      "A promise that depends on a switch or a limit (a feature turned on, a count set low) is proved by running the app with that setting, not by reading the code.",
      `- Run \`${BSF} sandbox restart --set NAME=value\` (repeat \`--set\` for more). The app starts again with those settings added. With no \`--set\` it goes back to how it was.`,
      "- Take the names from the code and the example settings file. Say which names you set and what the app did. Never write the values down.",
      "- Secrets and the factory's own names are refused. Everything else is allowed.",
      "- \"The sandbox has it off\" is never a reason to leave such a promise unchecked. Restart it with the setting on.",
      "",
    );
  }
  out.push(
    "## Save proof",
    "",
    "- Use it the way a person would: the normal path, then the empty case, the error case and a repeat. Check the side effect too (a saved row, a message sent, a file written).",
    "- Save what you saw and record each file with `bsf evidence add`. For a page, add `--route \"/path\"` and `--viewport 390x844`.",
    "- Wherever there is something to watch, save a short recording as well, started before the first step and stopped after the last.",
    "",
  );
  return out.join("\n");
}

/**
 * Write the default page when the repository has none, and keep it out of commits.
 *
 * root: the checkout.
 * m: the recipe's ways.
 * exclude: how to keep a path out of commits.
 * Returns true when it wrote one. A file that already exists, tracked or not, is left exactly as it is.
 */
export function ensureHowToUse(root: string, m: WayInput, exclude: (root: string, path: string) => void): boolean {
  const file = join(root, HOW_TO_USE_PATH);
  if (existsSync(file)) return false;
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, defaultHowToUse(m));
  exclude(root, HOW_TO_USE_PATH);
  return true;
}
