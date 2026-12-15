"use client";

/**
 * How a person gets the factory: add one skill to their coding agent, then ask
 * it to set the factory up. Shown as a dialog on the landing page and, without
 * the dialog, in the note an empty factory shows.
 */

import { useEffect, useRef, useState } from "react";
import { Dialog } from "@/components/ui";
import { CLI_INSTALL_COMMAND, copyText, SETUP_README_URL, SETUP_REQUEST, SKILL_INSTALL_COMMAND } from "@/lib/install";

/** How long "Copied" stays on the button before it says "Copy" again. */
const COPIED_FOR_MS = 2200;

/**
 * Copies through a hidden textarea and the browser's old copy command.
 *
 * The modern clipboard only works on a secure page with focus, and a person
 * about to run a command should not be left with a button that does nothing.
 * Returns whether the browser reported the copy worked.
 */
function legacyCopy(text: string): boolean {
  const area = document.createElement("textarea");
  area.value = text;
  area.setAttribute("readonly", "");
  area.className = "copy-scratch";
  document.body.appendChild(area);
  area.select();
  try {
    return document.execCommand("copy");
  } finally {
    area.remove();
  }
}

/**
 * A line of text to run or say, with a button that copies it.
 *
 * text: what is shown and what is copied.
 * label: what a screen reader calls the line, such as "Install command".
 * prompt: the character shown before the text, "$" for a shell command and
 *   nothing for a sentence to say to an agent.
 * If the browser refuses to copy, the text is selected and the button says to
 * press the copy keys, so the person is never told it worked when it did not.
 */
export function CopyLine({ text, label, prompt }: { text: string; label: string; prompt?: string }) {
  const [state, setState] = useState<"idle" | "copied" | "failed">("idle");
  const code = useRef<HTMLElement>(null);
  const timer = useRef<number | undefined>(undefined);
  useEffect(() => () => window.clearTimeout(timer.current), []);

  const copy = async (): Promise<void> => {
    const result = await copyText(text, { clipboard: navigator.clipboard, legacy: legacyCopy });
    setState(result);
    window.clearTimeout(timer.current);
    if (result === "failed" && code.current !== null) {
      const range = document.createRange();
      range.selectNodeContents(code.current);
      const selection = window.getSelection();
      selection?.removeAllRanges();
      selection?.addRange(range);
    }
    timer.current = window.setTimeout(() => setState("idle"), result === "copied" ? COPIED_FOR_MS : COPIED_FOR_MS * 3);
  };

  return (
    <div className="copyline">
      <div className="copyline-text" role="group" aria-label={label}>
        {prompt !== undefined && (
          <span className="copyline-prompt" aria-hidden="true">
            {prompt}
          </span>
        )}
        <code ref={code}>{text}</code>
      </div>
      <button className={state === "copied" ? "btn small copied" : "btn small"} type="button" onClick={() => void copy()}>
        {state === "copied" ? "Copied" : state === "failed" ? "Press Ctrl+C" : "Copy"}
      </button>
      <span className="copy-status" role="status" aria-live="polite">
        {state === "copied" ? `Copied: ${text}` : state === "failed" ? "Copying was blocked. The text is selected; press Ctrl+C or Command+C." : ""}
      </span>
    </div>
  );
}

/** The setup steps themselves, without a frame, so a page or a dialog can hold them. */
export function InstallSteps() {
  return (
    <ol className="install-steps">
      <li>
        <h3>Run the CLI in your repository</h3>
        <CopyLine text={CLI_INSTALL_COMMAND} label="CLI install command" prompt="$" />
        <p className="install-hint">Installs the workflows, prompts, and runner via npm (Node 22+). Then run <code>npx build-software-factory connect</code> to connect Claude Code, Codex, Copilot, Antigravity, or 16+ API providers.</p>
      </li>
      <li>
        <h3>Or add the thin agent skill and let your coding agent set it up</h3>
        <CopyLine text={SKILL_INSTALL_COMMAND} label="Install command" prompt="$" />
        <CopyLine text={SETUP_REQUEST} label="What to say to your agent" />
        <p className="install-hint">Pure Markdown skill (zero bundled code). Works with Claude Code, Codex, Antigravity, Cursor, and Copilot — discovers your sandbox, connects your active harness, and opens one setup PR.</p>
      </li>
    </ol>
  );
}

/**
 * The landing page's "Set it up" dialog.
 *
 * onClose: called when the person dismisses it with Escape, the backdrop or the button.
 * It replaces a link to the repository: someone who clicked "Set it up" wants the
 * command in front of them, not a code host to read.
 */
export function InstallDialog({ onClose }: { onClose: () => void }) {
  return (
    <Dialog title="Set up your software factory" onClose={onClose} size="sheet" label="Set up your software factory">
      <p className="install-lede">Two steps, both from your own machine. After that, everything runs in your GitHub Actions.</p>
      <InstallSteps />
      <p className="install-needs">
        You need a GitHub repository you administer, the <code>gh</code> CLI signed in, and an Anthropic API key. The key goes on GitHub, as an Actions secret, never in the chat.
      </p>
      <div className="acts end">
        <a className="btn quiet" href={SETUP_README_URL} target="_blank" rel="noopener noreferrer">
          Read the README first
        </a>
        <button className="btn" type="button" onClick={onClose}>
          Done
        </button>
      </div>
    </Dialog>
  );
}
