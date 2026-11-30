/**
 * Sealing the development environment for GitHub.
 *
 * Purpose:
 *     The settings screen reads an env file in the browser and seals it
 *     with GitHub's public key. The plain text is not sent to the factory
 *     and is not written into the page.
 *
 * Key terms:
 *     - Sealed box: libsodium's box that only GitHub's private key opens.
 *     - Public key: the key GitHub publishes for this repository's secrets.
 */

import { seal } from "tweetnacl-sealedbox-js";

/**
 * Whether a value starts a quote it does not finish on the same line.
 *
 * value: the text after the first `=` of a setting line, trimmed at the start.
 * Returns true when a single or double quote opens without closing on that line.
 */
function opensQuote(value: string): boolean {
  const quote = value[0];
  if (quote !== '"' && quote !== "'") return false;
  return value.indexOf(quote, 1) === -1;
}

/**
 * Strip blank lines, comment lines, and non-setting lines from an env file before sealing.
 *
 * GitHub Actions masks every line of a multi-line secret across all job logs.
 * Keeping comments or blank lines causes tokens like `#` or empty lines to be
 * redacted across every workflow step. Multi-line quoted values stay intact.
 *
 * plain: raw text of a local `.env` file attached in the browser.
 * Returns cleaned `KEY=value` lines joined with `\n`.
 */
export function cleanEnvText(plain: string): string {
  const kept: string[] = [];
  const lines = plain.split(/\r?\n/);
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i] ?? "";
    const trimmed = line.trim();
    if (trimmed === "" || trimmed.startsWith("#")) continue;
    const match = /^(?:export\s+)?[A-Za-z_][A-Za-z0-9_]*\s*=(.*)$/.exec(trimmed);
    if (match === null) continue;
    kept.push(line);
    const value = (match[1] ?? "").trimStart();
    while (opensQuote(value) && i + 1 < lines.length) {
      i += 1;
      const next = lines[i] ?? "";
      kept.push(next);
      if (next.indexOf(value[0]!) !== -1) break;
    }
  }
  return kept.length === 0 ? "" : `${kept.join("\n")}\n`;
}

/**
 * Seal an env file so it can be stored as FACTORY_SANDBOX_ENV.
 *
 * plain: the env file. Comments and blank lines are stripped before sealing;
 *   the value is not returned and must not be logged.
 * publicKey: the base64 key from GitHub.
 * Returns the sealed box as base64.
 */
export function sealEnv(plain: string, publicKey: string): string {
  const cleaned = cleanEnvText(plain);
  const message = new TextEncoder().encode(cleaned);
  const key = Uint8Array.from(atob(publicKey), (c) => c.charCodeAt(0));
  const boxed = seal(message, key);
  let binary = "";
  for (const byte of boxed) binary += String.fromCharCode(byte);
  return btoa(binary);
}
