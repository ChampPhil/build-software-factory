import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const css = readFileSync(join(__dirname, "..", "styles", "globals.css"), "utf8");

describe("long text", () => {
  it("wraps everywhere, from one shared rule", () => {
    expect(css).toMatch(/body\s*\{\s*overflow-wrap:\s*anywhere;\s*\}/);
  });
  it("lets lists, cards and the Up next links shrink to their column", () => {
    const at = css.indexOf(":where(ul, ol, li");
    expect(at).toBeGreaterThan(-1);
    const rule = css.slice(at, css.indexOf("}", at));
    expect(rule).toMatch(/min-width:\s*0/);
    expect(rule).toMatch(/overflow-wrap:\s*anywhere/);
    for (const sel of ["ul", "li", "article", ".cand", ".mini-list a"]) expect(rule).toContain(sel);
  });
});
