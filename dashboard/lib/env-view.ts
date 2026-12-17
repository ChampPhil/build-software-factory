/**
 * Pure display helper for the environment file screen (`/env/`).
 *
 * Counts the variables in a local `.env` file without ever returning or
 * formatting a secret value.
 */

/**
 * Count how many variable assignments appear in a local `.env` file without
 * returning or exposing any values.
 *
 * text: raw text read from the selected `.env` file in the browser.
 */
export function countEnvKeys(text: string): number {
  const keys = new Set<string>();
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (line === "" || line.startsWith("#")) continue;
    const stripped = line.startsWith("export ") ? line.slice("export ".length).trim() : line;
    const match = /^([A-Za-z_][A-Za-z0-9_]*)\s*=/.exec(stripped);
    if (match?.[1] !== undefined) keys.add(match[1]);
  }
  return keys.size;
}
