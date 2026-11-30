/**
 * Turn the person's local env files into the text that is saved on GitHub.
 *
 * Purpose:
 *     The saved text is the GitHub secret FACTORY_SANDBOX_ENV. GitHub hides
 *     every line of a secret wherever that line shows up in a later job's
 *     logs or outputs. A raw env file has comment lines, divider lines and a
 *     lone `#`, so every `#` in every log and every job output got hidden,
 *     and a setup step lost the brief it hands its writer. This keeps only
 *     the lines that carry a setting.
 *
 * Key terms:
 *     - Setting line: `NAME=value`, optionally with `export` in front.
 *     - Multi-line value: a value that opens a quote and closes it on a later
 *       line (a private key). Its lines are kept together and untouched.
 *
 * Non-obvious behavior:
 *     - Comment lines, blank lines and lines that are not a setting are
 *       dropped. The app does not read them either.
 *     - A value is never changed. Quotes and spaces stay as they were.
 */

/**
 * Whether a value starts a quote it does not finish on the same line.
 *
 * value: the text after the first `=` of a setting line, already trimmed at
 * the start.
 * Returns true when the value opens a single or double quote and the quote
 * does not close later on the same line.
 */
function opensQuote(value) {
  const quote = value[0];
  if (quote !== '"' && quote !== "'") return false;
  return value.indexOf(quote, 1) === -1;
}

/**
 * The text to save as FACTORY_SANDBOX_ENV.
 *
 * files: the contents of each env file, shallowest first. Later files win,
 * the way the sandbox reads them.
 * exclude: optional set of variable names to omit (for example production keys
 * marked `fake` or `ignore` so they are never uploaded to GitHub).
 * Returns one setting per line, joined by newlines, with a final newline.
 * Returns an empty string when no file has a setting.
 */
export function cleanEnvBlob(files, exclude = new Set()) {
  const kept = [];
  for (const text of files) {
    const lines = text.split(/\r?\n/);
    for (let i = 0; i < lines.length; i += 1) {
      const line = lines[i];
      const trimmed = line.trim();
      if (trimmed === "" || trimmed.startsWith("#")) continue;
      const match = /^(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=(.*)$/.exec(trimmed);
      if (match === null) continue;
      const key = match[1];
      const value = match[2].trimStart();
      const block = [line];
      // A quote that is still open carries on to the next lines.
      while (opensQuote(value) && i + 1 < lines.length) {
        i += 1;
        block.push(lines[i]);
        const closes = lines[i].indexOf(value[0]) !== -1;
        if (closes) break;
      }
      if (!exclude.has(key)) kept.push(...block);
    }
  }
  return kept.length === 0 ? "" : `${kept.join("\n")}\n`;
}

if (
  process.argv[1] !== undefined &&
  process.argv[1].endsWith("env-blob.mjs") &&
  (process.argv.includes("--help") || process.argv.includes("-h"))
) {
  process.stdout.write("env-blob.mjs — helper imported by env-screen.mjs to strip comment/blank lines from env files.\n");
  process.exit(0);
}
