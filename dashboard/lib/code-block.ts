import { isValidElement, type ReactNode } from "react";

/**
 * Reading a fenced code block in the chat after the syntax highlighter has run.
 *
 * The highlighter (rehype-highlight) changes two things a renderer must look past: it puts `hljs`
 * in front of the `language-…` class, and it splits the code into coloured spans. A check that
 * expected the class to start with `language-`, or the children to be one string, never saw a
 * ```mermaid or ```jsx-artifact block, so the chief's diagrams and mockups showed as raw code.
 */

/** The block's language, wherever `language-x` sits in the class list ("hljs language-mermaid" is "mermaid"). */
export function codeLanguage(className: string | undefined): string {
  return /(?:^|\s)language-([\w-]+)/.exec(className ?? "")?.[1]?.toLowerCase() ?? "";
}

/** The plain text of a code block, however the highlighter wrapped it. */
export function nodeText(node: ReactNode): string {
  if (node === null || node === undefined || typeof node === "boolean") return "";
  if (typeof node === "string" || typeof node === "number") return String(node);
  if (Array.isArray(node)) return node.map(nodeText).join("");
  if (isValidElement<{ children?: ReactNode }>(node)) return nodeText(node.props.children);
  return "";
}
