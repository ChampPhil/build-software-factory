/**
 * Make a flowchart's node labels safe to draw.
 *
 * Why this exists: agents write diagrams, and Mermaid reads a label that starts
 * with a slash (`D[/autopilots]`) as the start of a slanted box that must end
 * with `/]`. The page never ends, the diagram does not draw, and GitHub shows
 * the same failure on the pull request. A label may always be put in quotes,
 * and a quoted label draws exactly the text it holds, so the fix is to quote
 * any label that holds a character Mermaid gives a meaning to.
 *
 * What it does: in a flowchart (`flowchart` or `graph`), a node written as
 * `ID[text]`, `ID(text)` or `ID{text}` whose text is not already quoted and holds
 * one of `/ \ ( ) [ ] { } " # ; < > | &` becomes `ID["text"]`. A real slanted
 * box (`[/text/]`, `[\text\]`) is left alone, and so are the double shapes
 * (`[[ ]]`, `(( ))`, `{{ }}`, `([ ])`, `[( )]`). Any other kind of diagram, and
 * any diagram with nothing to fix, comes back exactly as it went in. Running it
 * twice changes nothing more.
 *
 * @param source - the Mermaid text, without a code fence
 */
export function tidyMermaid(source: string): string {
  // A diagram may open with a front-matter block (`---` ... `---`): the kind is the first line after it.
  const all = source.split("\n").map((l) => l.trim());
  const body = all[0] === "---" && all.indexOf("---", 1) > 0 ? all.slice(all.indexOf("---", 1) + 1) : all;
  const first = body.find((l) => l !== "" && !l.startsWith("%%"));
  if (first === undefined || !/^(flowchart|graph)\b/i.test(first)) return source;
  return source
    .split("\n")
    .map((line) => (/^\s*(%%|subgraph\b|end\b|classDef\b|class\b|style\b|linkStyle\b|click\b|direction\b)/.test(line) ? line : tidyLine(line)))
    .join("\n");
}

const RISKY = /[/\\()[\]{}"#;<>|&]/;
const ID = /[A-Za-z_][A-Za-z0-9_]*/y;
const CLOSER: Readonly<Record<string, string>> = { "[": "]", "(": ")", "{": "}" };

function tidyLine(line: string): string {
  let out = "";
  let i = 0;
  while (i < line.length) {
    const ch = line[i]!;
    // Text on an edge is not a node: `|text|` and `-- text -->`.
    if (ch === "|") {
      const end = line.indexOf("|", i + 1);
      if (end === -1) return out + line.slice(i);
      out += line.slice(i, end + 1);
      i = end + 1;
      continue;
    }
    if (ch === "-" && /^--(?!>)\s/.test(line.slice(i, i + 4))) {
      const end = line.indexOf("--", i + 2);
      if (end === -1) return out + line.slice(i);
      out += line.slice(i, end);
      i = end;
      continue;
    }
    const prev = i === 0 ? "" : line[i - 1]!;
    if (/[A-Za-z0-9_]/.test(prev) || !/[A-Za-z_]/.test(ch)) {
      out += ch;
      i++;
      continue;
    }
    ID.lastIndex = i;
    const m = ID.exec(line);
    if (m === null) {
      out += ch;
      i++;
      continue;
    }
    const id = m[0];
    const open = line[i + id.length];
    if (open === undefined || !(open in CLOSER)) {
      out += id;
      i += id.length;
      continue;
    }
    const start = i + id.length + 1;
    const next = line[start];
    // Double shapes and the stadium or cylinder forms: not touched.
    if ((open === "[" && (next === "[" || next === "(")) || (open === "(" && (next === "(" || next === "[")) || (open === "{" && next === "{")) {
      out += id + open;
      i = start;
      continue;
    }
    const end = closeOf(line, start, open);
    if (end === -1) {
      out += id + open;
      i = start;
      continue;
    }
    const inner = line.slice(start, end);
    const done = id + (shapeOk(open, inner) ? open + inner : `${open}"${inner.replace(/"/g, "#quot;")}"`) + CLOSER[open];
    out += done;
    i = end + 1;
  }
  return out;
}

/** The index of the closing bracket that matches an opener, or -1. Round brackets nest; a quoted label ends at its closing quote. */
function closeOf(line: string, from: number, open: string): number {
  const close = CLOSER[open]!;
  if (line[from] === '"') {
    const q = line.indexOf('"', from + 1);
    return q !== -1 && line[q + 1] === close ? q + 1 : -1;
  }
  if (open !== "(") return line.indexOf(close, from);
  let depth = 1;
  for (let j = from; j < line.length; j++) {
    if (line[j] === "(") depth++;
    else if (line[j] === ")" && --depth === 0) return j;
  }
  return -1;
}

/** True when the label can stay as written: it holds nothing risky, is already quoted, or is a real slanted box. */
function shapeOk(open: string, inner: string): boolean {
  if (inner.startsWith('"') && inner.endsWith('"') && inner.length >= 2) return true;
  if (open === "[" && /^[/\\].*[/\\]$/.test(inner) && inner.length >= 2) return true;
  return !RISKY.test(inner);
}
