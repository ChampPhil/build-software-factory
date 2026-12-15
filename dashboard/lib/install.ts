/**
 * What a person types to get the factory, in one place.
 *
 * The landing page's install widget and the empty-factory note both show these,
 * and the README carries the same command; a test holds the README to this
 * string, so changing it here without the README (or the reverse) fails.
 */

/** The standalone npx CLI command that installs the factory directly into a repository. */
export const CLI_INSTALL_COMMAND = "npx build-software-factory init";

/**
 * The one command that adds the thin pure-Markdown setup skill to a person's coding agent.
 *
 * `-g` installs it for the user rather than into the repository they happen to
 * be standing in, so nothing from the skill lands in the project being set up.
 */
export const SKILL_INSTALL_COMMAND = "npx skills add ChampPhil/build-software-factory -g";

/** The sentence a person says to their agent, in their own repository, once the skill is added. */
export const SETUP_REQUEST = "Set up the software factory on this repo.";

/** Where the full instructions live, for the person who wants to read before running anything. */
export const SETUP_README_URL = "https://github.com/ChampPhil/build-software-factory#readme";

/** The browser's async clipboard, reduced to the one method this uses. */
export interface ClipboardLike {
  writeText: (text: string) => Promise<void>;
}

/**
 * The ways a browser can be asked to copy, so the choice can be tested without one.
 *
 * clipboard: the modern clipboard, absent on an insecure page or in an old browser.
 * legacy: the select-and-copy fallback; returns whether the browser said it worked.
 */
export interface CopyDeps {
  clipboard?: ClipboardLike | undefined;
  legacy?: ((text: string) => boolean) | undefined;
}

/**
 * Puts text on the clipboard, trying the modern clipboard and then the old one.
 *
 * text: what to copy.
 * deps: the two copy mechanisms to try, in that order.
 * Returns "copied" when one worked, and "failed" when neither did, so the caller
 * can tell the person to copy by hand instead of claiming success.
 */
export async function copyText(text: string, deps: CopyDeps): Promise<"copied" | "failed"> {
  if (deps.clipboard !== undefined) {
    try {
      await deps.clipboard.writeText(text);
      return "copied";
    } catch {
      // Permission denied or no focus: fall through to the older route.
    }
  }
  try {
    if (deps.legacy?.(text) === true) return "copied";
  } catch {
    // Nothing else to try.
  }
  return "failed";
}
