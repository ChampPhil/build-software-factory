/**
 * Plain-words checks shared by the runner (when it writes a reason) and the dashboard (when it shows one that was
 * written before, or by something that did not use the runner's helper). One place, so they never drift apart.
 */

/** Markdown marks that would show up as stray symbols in a plain sentence. */
export function stripMarkdown(text: string): string {
  return text
    .replace(/```[\s\S]*?```/g, " ")
    .replace(/`([^`]*)`/g, "$1")
    .replace(/\*\*([^*]+)\*\*/g, "$1")
    .replace(/(^|\s)[*_]{1,2}([^*_\n]+)[*_]{1,2}(?=\s|$)/g, "$1$2")
    .replace(/^\s{0,3}#{1,6}\s+/gm, "")
    .replace(/^\s*[-*>]\s+/gm, "")
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    .replace(/`/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

/** Whether a piece of text reads as a shell command, a flag list or tool output rather than a sentence. */
export function looksTechnical(text: string): boolean {
  return (
    /(^|\s)(--?[a-z][\w-]*)(=|\s|$)/i.test(text) ||
    /\b[A-Z][A-Z0-9_]{2,}=\S/.test(text) ||
    /\b(docker|npm|npx|pnpm|yarn|pip|git|curl|bash|sh|node|python|make|cargo|go)\s+(run|install|ci|exec|build|test|pull|push|clone|-)/i.test(text) ||
    /Command failed|exited with code|exit status|ENOENT|EACCES|ECONNREFUSED|stack trace|at \S+ \(.+:\d+:\d+\)|\bTraceback\b/.test(text) ||
    /[|&;]{1,2}\s*\S/.test(text) ||
    /(?:^|\s)(?:\/|[A-Za-z]:\\)[\w./\\-]{6,}/.test(text)
  );
}

const STORED_MAX = 420;

/**
 * A reason someone stored earlier, made safe to read. Plain words pass through (markdown marks removed). A command
 * line, tool output or anything very long is replaced by one plain sentence, so a raw command (and any password in
 * it) is never shown. The full text stays in the record for a details fold.
 */
export function plainStoredReason(stored: string): string {
  const flat = stripMarkdown(stored);
  if (flat !== "" && flat.length <= STORED_MAX && !looksTechnical(flat)) return /[.!?]$/.test(flat) ? flat : `${flat}.`;
  return "A step in the sandbox failed. Open the request to see what happened, then reply here to try again.";
}
