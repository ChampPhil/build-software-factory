/**
 * Purpose:
 *   A small, dependency-free Markdown reader for the text the factory and GitHub hand the dashboard:
 *   factory conversation turns, pull request comments and pull request descriptions. It turns a
 *   string into plain data (blocks and inline pieces) that `components/prose.tsx` draws as React
 *   elements, and that `plainText` flattens into one clean line for places that cannot show
 *   formatting (a title, a list row, a search result).
 *
 * Why not render HTML:
 *   The text comes from agents and strangers. This reader never produces HTML and never passes any
 *   through: a `<script>` in a comment is just the characters `<script>`. Links are limited to
 *   `http` and `https` addresses.
 *
 * Key terms:
 *   - Block: a paragraph, heading, list, quote, code block, table or rule.
 *   - Inline: a run of text inside a block: plain text, `code`, **bold**, *emphasis* or a link.
 *   - Soft break: a single newline inside a paragraph. Chat text keeps it as a line break.
 *
 * Exports:
 *   - `Inline`, `Block`, `ListItem`: the shapes the reader produces.
 *   - `parseInline`: one line of text into inline pieces.
 *   - `parseMarkdown`: a whole body into blocks.
 *   - `plainText`: a whole body into one line of plain words with no Markdown marks.
 */

/** One piece of text inside a block. */
export type Inline =
  | { readonly t: "text"; readonly v: string }
  | { readonly t: "code"; readonly v: string }
  | { readonly t: "strong"; readonly c: readonly Inline[] }
  | { readonly t: "em"; readonly c: readonly Inline[] }
  | { readonly t: "link"; readonly href: string; readonly c: readonly Inline[] }
  | { readonly t: "img"; readonly src: string; readonly alt: string }
  | { readonly t: "sub"; readonly c: readonly Inline[] }
  | { readonly t: "sup"; readonly c: readonly Inline[] }
  | { readonly t: "kbd"; readonly c: readonly Inline[] }
  | { readonly t: "br" };

/** One list entry. `checked` is null for an ordinary bullet and true or false for a `[x]` / `[ ]` task. */
export interface ListItem {
  readonly checked: boolean | null;
  readonly c: readonly Inline[];
  /** Lists nested under this entry. */
  readonly sub?: readonly Block[];
}

/** One block of a document. */
export type Block =
  | { readonly t: "p"; readonly c: readonly Inline[] }
  | { readonly t: "h"; readonly level: 1 | 2 | 3 | 4; readonly c: readonly Inline[] }
  | { readonly t: "list"; readonly ordered: boolean; readonly start?: number; readonly items: readonly ListItem[] }
  | { readonly t: "quote"; readonly blocks: readonly Block[] }
  | { readonly t: "code"; readonly v: string }
  | { readonly t: "table"; readonly head: readonly (readonly Inline[])[]; readonly rows: readonly (readonly (readonly Inline[])[])[] }
  | { readonly t: "details"; readonly summary: readonly Inline[]; readonly blocks: readonly Block[] }
  | { readonly t: "hr" };

const ESCAPABLE = /[\\`*_{}[\]()#+\-.!>|~]/;
const URL_AT_START = /^https?:\/\/[^\s<>()]*[^\s<>().,;:!?'"*_]/;

/**
 * Reads one stretch of text into inline pieces.
 *
 * Understands backtick code, `**bold**` / `__bold__`, `*emphasis*` / `_emphasis_`, `[text](https://…)`
 * links, bare `https://…` addresses and backslash escapes. Anything it does not recognise stays as
 * text, so an unmatched `*` is simply a star.
 *
 * @param s - Text with no newlines in it (newlines are turned into breaks by `parseMarkdown`).
 * @returns The inline pieces in order.
 */
export function parseInline(s: string): readonly Inline[] {
  const out: Inline[] = [];
  let buf = "";
  const flush = (): void => {
    if (buf !== "") {
      out.push({ t: "text", v: buf });
      buf = "";
    }
  };
  let i = 0;
  while (i < s.length) {
    const ch = s[i]!;
    const rest = s.slice(i);

    if (ch === "\\" && i + 1 < s.length && ESCAPABLE.test(s[i + 1]!)) {
      buf += s[i + 1];
      i += 2;
      continue;
    }

    if (ch === "`") {
      const m = /^(`+)([\s\S]*?[^`])\1(?!`)/.exec(rest);
      if (m !== null) {
        flush();
        out.push({ t: "code", v: m[2]!.trim() });
        i += m[0].length;
        continue;
      }
    }

    if (rest.startsWith("**") || rest.startsWith("__")) {
      const mark = rest.slice(0, 2);
      const end = s.indexOf(mark, i + 2);
      if (end > i + 2 && !/\s/.test(s[i + 2]!) && !/\s/.test(s[end - 1]!)) {
        flush();
        out.push({ t: "strong", c: parseInline(s.slice(i + 2, end)) });
        i = end + 2;
        continue;
      }
    }

    if (ch === "*" && i + 1 < s.length && !/[\s*]/.test(s[i + 1]!)) {
      const end = s.indexOf("*", i + 1);
      if (end > i + 1 && !/\s/.test(s[end - 1]!)) {
        flush();
        out.push({ t: "em", c: parseInline(s.slice(i + 1, end)) });
        i = end + 1;
        continue;
      }
    }

    if (ch === "_" && (i === 0 || /[^A-Za-z0-9_]/.test(s[i - 1]!)) && i + 1 < s.length && !/[\s_]/.test(s[i + 1]!)) {
      let end = s.indexOf("_", i + 1);
      while (end !== -1 && /[A-Za-z0-9]/.test(s[end + 1] ?? "")) end = s.indexOf("_", end + 1);
      if (end > i + 1 && !/\s/.test(s[end - 1]!)) {
        flush();
        out.push({ t: "em", c: parseInline(s.slice(i + 1, end)) });
        i = end + 1;
        continue;
      }
    }

    if (ch === "!" && s[i + 1] === "[") {
      const m = /^!\[([^\]]*)\]\((https?:\/\/[^\s)]+)(?:\s+"[^"]*")?\)/.exec(rest);
      if (m !== null) {
        flush();
        out.push({ t: "img", src: m[2]!, alt: m[1]! });
        i += m[0].length;
        continue;
      }
    }

    if (ch === "<") {
      // The few HTML elements GitHub renders in factory text, read into the
      // same plain nodes as Markdown. Nothing is ever passed through as HTML.
      const br = /^<br\s*\/?>/i.exec(rest);
      if (br !== null) {
        flush();
        out.push({ t: "br" });
        i += br[0].length;
        continue;
      }
      const img = /^<img\b([^>]*)\/?>/i.exec(rest);
      if (img !== null) {
        const src = /\bsrc\s*=\s*"(https?:\/\/[^"\s]+)"/i.exec(img[1]!)?.[1];
        const alt = /\balt\s*=\s*"([^"]*)"/i.exec(img[1]!)?.[1] ?? "";
        flush();
        if (src !== undefined) out.push({ t: "img", src, alt });
        i += img[0].length;
        continue;
      }
      const wrap = /^<(sub|sup|kbd)>([\s\S]*?)<\/\1>/i.exec(rest);
      if (wrap !== null) {
        flush();
        out.push({ t: wrap[1]!.toLowerCase() as "sub" | "sup" | "kbd", c: parseInline(wrap[2]!) });
        i += wrap[0].length;
        continue;
      }
    }

    if (ch === "[") {
      const m = /^\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/.exec(rest);
      if (m !== null) {
        flush();
        out.push({ t: "link", href: m[2]!, c: parseInline(m[1]!) });
        i += m[0].length;
        continue;
      }
    }

    if (ch === "h" && (i === 0 || /[\s([]/.test(s[i - 1]!))) {
      const m = URL_AT_START.exec(rest);
      if (m !== null) {
        flush();
        out.push({ t: "link", href: m[0], c: [{ t: "text", v: m[0] }] });
        i += m[0].length;
        continue;
      }
    }

    buf += ch;
    i++;
  }
  flush();
  return out;
}

/** Splits `a\nb` into inline pieces with a break between the lines. */
function lines(text: string, breaks: boolean): readonly Inline[] {
  const out: Inline[] = [];
  text.split("\n").forEach((line, n) => {
    if (n > 0) out.push(breaks ? { t: "br" } : { t: "text", v: " " });
    out.push(...parseInline(line.trim()));
  });
  return out;
}

/** The line gh-aw signs a comment with: run id, model and credits, which mean nothing to a reader. */
const SIGNATURE = /^> Generated by \[[^\]]+\]\(https:\/\/github\.com\/[^)]+\/actions\/runs\/\d+\).*$/gm;

const FENCE = /^\s*(```|~~~)/;
const HEADING = /^\s{0,3}(#{1,6})\s+(.*?)\s*#*\s*$/;
const BULLET = /^(\s*)([-*+])\s+(.*)$/;
const NUMBERED = /^(\s*)(\d+)[.)]\s+(.*)$/;
const RULE = /^\s{0,3}([-*_])(\s*\1){2,}\s*$/;
const QUOTE = /^\s{0,3}>\s?(.*)$/;
const ROW = /^\s*\|.*\|\s*$/;
const DIVIDER = /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?\s*$/;

const cells = (row: string): string[] => row.trim().replace(/^\|/, "").replace(/\|$/, "").split("|").map((c) => c.trim());

/**
 * Reads a whole Markdown body into blocks.
 *
 * Hidden `<!-- … -->` markers are dropped. A single newline inside a paragraph becomes a line break
 * when `breaks` is true (the way chat text reads) and a space when it is false (the way a pull
 * request description reads).
 *
 * @param md - The Markdown text.
 * @param options - `breaks`: keep single newlines as line breaks. Defaults to true.
 * @returns Blocks in document order. Empty for blank input.
 */
export function parseMarkdown(md: string | null | undefined, options: { readonly breaks?: boolean } = {}): readonly Block[] {
  const breaks = options.breaks ?? true;
  const src = (md ?? "").replace(/\r\n?/g, "\n").replace(/<!--[\s\S]*?-->/g, "").replace(SIGNATURE, "").split("\n");
  const blocks: Block[] = [];
  let para: string[] = [];
  const endPara = (): void => {
    if (para.length > 0) {
      blocks.push({ t: "p", c: lines(para.join("\n"), breaks) });
      para = [];
    }
  };

  let i = 0;
  while (i < src.length) {
    const line = src[i]!;

    if (line.trim() === "") {
      endPara();
      i++;
      continue;
    }

    if (/^\s*<details\b[^>]*>/i.test(line)) {
      endPara();
      // Everything up to the matching </details>, nested ones included.
      let depth = 0;
      const body: string[] = [];
      while (i < src.length) {
        const l = src[i]!;
        depth += (l.match(/<details\b[^>]*>/gi) ?? []).length;
        depth -= (l.match(/<\/details>/gi) ?? []).length;
        body.push(l);
        i++;
        if (depth <= 0) break;
      }
      const text = body.join("\n").replace(/^\s*<details\b[^>]*>/i, "").replace(/<\/details>\s*$/i, "");
      const sm = /^\s*<summary>([\s\S]*?)<\/summary>/i.exec(text);
      const rest = sm === null ? text : text.slice(sm[0].length);
      blocks.push({ t: "details", summary: parseInline((sm?.[1] ?? "Details").replace(/\s+/g, " ").trim()), blocks: parseMarkdown(rest, options) });
      continue;
    }

    const fence = FENCE.exec(line);
    if (fence !== null) {
      endPara();
      const body: string[] = [];
      i++;
      while (i < src.length && !src[i]!.trim().startsWith(fence[1]!)) body.push(src[i++]!);
      i++;
      blocks.push({ t: "code", v: body.join("\n") });
      continue;
    }

    const heading = HEADING.exec(line);
    if (heading !== null) {
      endPara();
      blocks.push({ t: "h", level: Math.min(4, heading[1]!.length) as 1 | 2 | 3 | 4, c: parseInline(heading[2]!) });
      i++;
      continue;
    }

    if (RULE.test(line) && para.length === 0) {
      blocks.push({ t: "hr" });
      i++;
      continue;
    }

    if (QUOTE.test(line)) {
      endPara();
      const inner: string[] = [];
      while (i < src.length && QUOTE.test(src[i]!)) {
        inner.push(QUOTE.exec(src[i]!)![1]!);
        i++;
      }
      blocks.push({ t: "quote", blocks: parseMarkdown(inner.join("\n"), options) });
      continue;
    }

    if (ROW.test(line) && i + 1 < src.length && DIVIDER.test(src[i + 1]!)) {
      endPara();
      const head = cells(line).map((c) => parseInline(c));
      i += 2;
      const rows: (readonly Inline[])[][] = [];
      while (i < src.length && ROW.test(src[i]!)) rows.push(cells(src[i++]!).map((c) => parseInline(c)));
      blocks.push({ t: "table", head, rows });
      continue;
    }

    const bullet = BULLET.exec(line);
    const numbered = bullet === null ? NUMBERED.exec(line) : null;
    if (bullet !== null || numbered !== null) {
      endPara();
      const ordered = numbered !== null;
      const marker = ordered ? NUMBERED : BULLET;
      const indent = (numbered ?? bullet)![1]!.length;
      const sibling = (l: string): RegExpExecArray | null => {
        const m = marker.exec(l);
        return m !== null && m[1]!.length < indent + 2 && !RULE.test(l) ? m : null;
      };
      const under = (l: string): boolean => /^\s*/.exec(l)![0].length >= indent + 2 && l.trim() !== "";
      const items: ListItem[] = [];
      while (i < src.length) {
        const m = sibling(src[i]!);
        if (m === null) break;
        let text = m[3]!;
        i++;
        // Wrapped lines belong to the item above them.
        while (i < src.length && under(src[i]!) && !BULLET.test(src[i]!) && !NUMBERED.test(src[i]!)) text += ` ${src[i++]!.trim()}`;
        // So does whatever is indented under it, which is read as its own Markdown.
        const nested: string[] = [];
        while (i < src.length && (under(src[i]!) || (src[i]!.trim() === "" && under(src[i + 1] ?? "")))) nested.push(src[i++]!);
        const pad = Math.min(...nested.filter((l) => l.trim() !== "").map((l) => /^\s*/.exec(l)![0].length));
        const sub = nested.length === 0 ? {} : { sub: parseMarkdown(nested.map((l) => l.slice(pad)).join("\n"), options) };
        const task = /^\[([ xX])\]\s+(.*)$/.exec(text);
        items.push(task === null ? { checked: null, c: parseInline(text), ...sub } : { checked: task[1] !== " ", c: parseInline(task[2]!), ...sub });
        // A blank line between two entries does not end the list.
        if (i < src.length && src[i]!.trim() === "" && sibling(src[i + 1] ?? "") !== null) i++;
      }
      const first = ordered ? Number(numbered[2]) : 1;
      blocks.push({ t: "list", ordered, ...(first === 1 ? {} : { start: first }), items });
      continue;
    }

    para.push(line);
    i++;
  }
  endPara();
  return blocks;
}

/** The words of some inline pieces, with every mark removed. */
function inlineWords(parts: readonly Inline[]): string {
  return parts
    .map((p) => {
      switch (p.t) {
        case "text":
        case "code":
          return p.v;
        case "br":
          return " ";
        case "strong":
        case "em":
        case "link":
        case "sub":
        case "sup":
        case "kbd":
          return inlineWords(p.c);
        case "img":
          return p.alt;
      }
    })
    .join("");
}

/** The words of a block, with every mark removed. */
function blockWords(b: Block): string[] {
  switch (b.t) {
    case "p":
    case "h":
      return [inlineWords(b.c)];
    case "list":
      return b.items.flatMap((it) => [inlineWords(it.c), ...(it.sub ?? []).flatMap(blockWords)]);
    case "quote":
      return b.blocks.flatMap(blockWords);
    case "details":
      return [inlineWords(b.summary), ...b.blocks.flatMap(blockWords)];
    case "code":
      return [b.v.replace(/\s+/g, " ").trim()];
    case "table":
      return [...b.head.map(inlineWords), ...b.rows.flatMap((r) => r.map(inlineWords))];
    case "hr":
      return [];
  }
}

/**
 * Turns Markdown into plain words on one line: no `#`, `>`, `**`, backticks, bullets, link
 * addresses or hidden markers. Used wherever formatting cannot be shown, such as a title, a
 * one-line list row or the name of an installed rule.
 *
 * @param md - Markdown text, or null.
 * @param max - Optional length limit. Longer text is cut at a word and ends with an ellipsis.
 * @returns The words, separated by single spaces.
 */
export function plainText(md: string | null | undefined, max?: number): string {
  const text = parseMarkdown(md, { breaks: false })
    .flatMap(blockWords)
    .map((s) => s.trim())
    .filter((s) => s !== "")
    .join(" ")
    .replace(/\s+/g, " ")
    .trim();
  if (max === undefined || text.length <= max) return text;
  const cut = text.slice(0, max);
  return `${cut.slice(0, Math.max(cut.lastIndexOf(" "), Math.floor(max * 0.6))).replace(/[\s.,;:]+$/, "")}…`;
}

/**
 * Where a GitHub address points inside this repository, for loading it with the
 * dashboard's own sign-in: `https://github.com/<repo>/blob/<ref>/<path>` and the
 * `raw.githubusercontent.com` form. Null for any other host or repository.
 *
 * @param url - The address from the text.
 * @param repo - This dashboard's repository, `owner/name`.
 */
export function repoMediaPath(url: string, repo: string): { readonly ref: string; readonly path: string } | null {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return null;
  }
  const parts = u.pathname.split("/").filter((x) => x !== "").map(decodeURIComponent);
  const same = (owner: string | undefined, name: string | undefined): boolean => `${owner}/${name}`.toLowerCase() === repo.toLowerCase();
  if (u.hostname === "github.com" && parts[2] === "blob" && parts.length >= 5 && same(parts[0], parts[1])) {
    return { ref: parts[3]!, path: parts.slice(4).join("/") };
  }
  if (u.hostname === "raw.githubusercontent.com" && parts.length >= 4 && same(parts[0], parts[1])) {
    return { ref: parts[2]!, path: parts.slice(3).join("/") };
  }
  return null;
}
