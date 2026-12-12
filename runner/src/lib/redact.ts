/**
 * Replace every given secret value in a text. Values shorter than 6
 * characters are left: replacing "true" or "3000" everywhere would hide the
 * text, not a secret. This is the one redaction every output the agent reads
 * from the runner goes through, whatever started the process that wrote it:
 * the runner's own commands, or a command the agent asked the runner to run
 * on its behalf (`bsf sandbox run`, a restart, a trial).
 */
export function redactValues(text: string, secrets: readonly string[]): string {
  let out = text;
  const values = [...new Set(secrets)].filter((v) => v.length >= 6).sort((a, b) => b.length - a.length);
  for (const v of values) out = out.split(v).join("[redacted]");
  return out;
}
