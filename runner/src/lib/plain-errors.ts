import type { ValidationFailure } from "./schema.js";

/**
 * Schema errors, said in plain words.
 *
 * The schema validator reports `must have required property` and a JSON
 * pointer. A person (or an agent that has to fix its own file) needs to read
 * which part is wrong and what to do. Both `bsf check` and the keep-what-is-valid
 * step of `bsf report store` say it through this one function.
 */

/** The parts of a JSON pointer, decoded. The root is no parts. */
export function pointerParts(path: string): string[] {
  if (path === "" || path === "/") return [];
  return path
    .slice(1)
    .split("/")
    .map((s) => s.replace(/~1/g, "/").replace(/~0/g, "~"));
}

/** The value a JSON pointer names, or undefined when there is none. */
export function valueAt(doc: unknown, path: string): unknown {
  let cur: unknown = doc;
  for (const part of pointerParts(path)) {
    if (cur === null || typeof cur !== "object") return undefined;
    cur = (cur as Record<string, unknown>)[part];
  }
  return cur;
}

/** Whether an error is about a length or a count. These are told apart because a text can be written again; nothing else can. */
export const isLengthError = (f: ValidationFailure): boolean => f.keyword === "maxLength" || f.keyword === "maxItems";

/** Errors that only repeat an inner error (`if`/`then` wrappers), left out of what is said. */
export const isWrapperError = (f: ValidationFailure): boolean => f.keyword === "if" || f.keyword === "oneOf" || f.keyword === "anyOf";

const pointerName = (path: string): string => (path === "/" || path === "" ? "the file" : `\`${path}\``);

const NOUN: Readonly<Record<string, string>> = { blocks: "block", focus: "focus item", problems: "problem", answers: "answer", documents: "document", files: "file", evidence: "proof file" };
const TOP: Readonly<Record<string, string>> = {
  summary: "The summary",
  focus: "The key things to focus on",
  problems: "The problems",
  answers: "The answers",
  blocks: "The proof blocks",
  documents: "The documents",
};
const cap = (s: string): string => s.charAt(0).toUpperCase() + s.slice(1);

/**
 * A part of a document named the way a person would say it ("Answer 2's evidence"),
 * for messages that are read by someone who has not seen the file.
 */
export function labelOf(path: string): string {
  const parts = pointerParts(path);
  const [a, b, c] = parts;
  if (a === undefined) return "The file";
  if (a === "summary" && b !== undefined) return `Summary line ${Number(b) + 1}`;
  if (b === undefined) return TOP[a] ?? `The ${a.replace(/_/g, " ")}`;
  if (/^\d+$/.test(b)) {
    const noun = NOUN[a] ?? a.replace(/_/g, " ");
    if (c === undefined) return `${cap(noun)} ${Number(b) + 1}`;
    if (a === "blocks") return `The ${c} of block ${Number(b) + 1}`;
    return `${cap(noun)} ${Number(b) + 1}'s ${c.replace(/_/g, " ")}`;
  }
  return `The ${parts.join(" ").replace(/_/g, " ")}`;
}

/**
 * One schema error as one plain sentence.
 *
 * @param f - the error
 * @param doc - the document it was found in, so a length can be said with its real size
 * @param name - how to name the part (default: its JSON pointer, for a writer who has to find it; `labelOf` for a person)
 */
export function plainError(f: ValidationFailure, doc?: unknown, name: (path: string) => string = pointerName): string {
  const at = name(f.path);
  const p = f.params ?? {};
  switch (f.keyword) {
    case "required":
      return `${at} is missing "${String(p["missingProperty"])}"`;
    case "additionalProperties":
      return `${at} has a field "${String(p["additionalProperty"])}" that does not belong there`;
    case "maxLength": {
      const v = doc === undefined ? undefined : valueAt(doc, f.path);
      const size = typeof v === "string" ? ` (${v.length} characters)` : "";
      return `${at} is too long${size}: the limit is ${String(p["limit"])} characters. Say it again, shorter`;
    }
    case "maxItems": {
      const v = doc === undefined ? undefined : valueAt(doc, f.path);
      const size = Array.isArray(v) ? ` (${v.length})` : "";
      return `${at} has too many items${size}: the limit is ${String(p["limit"])}`;
    }
    case "minLength":
      return `${at} is empty; it needs words`;
    case "minItems":
      return `${at} needs at least ${String(p["limit"])} item${p["limit"] === 1 ? "" : "s"}`;
    case "enum":
      return `${at} must be one of: ${(p["allowedValues"] as unknown[] | undefined)?.map((v) => `"${String(v)}"`).join(", ") ?? "the listed values"}`;
    case "const":
      return `${at} must be exactly "${String(p["allowedValue"])}"`;
    case "type":
      return `${at} must be ${/^[aeiou]/.test(String(p["type"])) ? "an" : "a"} ${String(p["type"])}`;
    case "pattern":
      return `${at} is not written the way this file needs it (it must match ${String(p["pattern"])})`;
    case "false schema":
      return `${at} is not allowed with the answer or choice given beside it`;
    default:
      return `${at}: ${f.message}`;
  }
}

/** Every error as a sentence, repeats and wrappers left out, each once. */
export function plainErrors(errors: readonly ValidationFailure[], doc?: unknown, name?: (path: string) => string): string[] {
  const out: string[] = [];
  for (const e of errors) {
    if (isWrapperError(e)) continue;
    const s = plainError(e, doc, name);
    if (!out.includes(s)) out.push(s);
  }
  return out;
}
