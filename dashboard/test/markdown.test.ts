import { describe, expect, it } from "vitest";
import { parseInline, parseMarkdown, plainText, repoMediaPath } from "../lib/markdown";

describe("factory text renders what GitHub renders, and never passes HTML through", () => {
  it("reads markdown images and the allowlisted inline HTML", () => {
    expect(parseInline("![shot](https://github.com/o/r/blob/abc/p/a.png)")).toEqual([{ t: "img", src: "https://github.com/o/r/blob/abc/p/a.png", alt: "shot" }]);
    expect(parseInline('<img src="https://x.test/a.gif" alt="preview" width="400">')).toEqual([{ t: "img", src: "https://x.test/a.gif", alt: "preview" }]);
    expect(parseInline("H<sub>2</sub>O and x<sup>2</sup>, press <kbd>Ctrl</kbd><br>next")).toEqual([
      { t: "text", v: "H" }, { t: "sub", c: [{ t: "text", v: "2" }] }, { t: "text", v: "O and x" }, { t: "sup", c: [{ t: "text", v: "2" }] },
      { t: "text", v: ", press " }, { t: "kbd", c: [{ t: "text", v: "Ctrl" }] }, { t: "br" }, { t: "text", v: "next" },
    ]);
  });

  it("keeps anything else as the characters it is", () => {
    expect(parseInline("<script>alert(1)</script>")).toEqual([{ t: "text", v: "<script>alert(1)</script>" }]);
    expect(parseInline('<img src="javascript:alert(1)">')).toEqual([]);
  });

  it("reads details blocks with their summary and nested markdown", () => {
    const b = parseMarkdown("<details>\n<summary>Raw <b>logs</b></summary>\n\n- one\n- two\n\n</details>\nafter");
    expect(b[0]).toMatchObject({ t: "details", blocks: [{ t: "list", items: [{ c: [{ t: "text", v: "one" }] }, { c: [{ t: "text", v: "two" }] }] }] });
    expect(b[1]).toEqual({ t: "p", c: [{ t: "text", v: "after" }] });
    expect(plainText("<details><summary>More</summary>\nhidden words\n</details>")).toBe("More hidden words");
  });

  it("finds this repository's stored media, and only this repository's", () => {
    expect(repoMediaPath("https://github.com/O/R/blob/abc123/reports/x/a.mp4?raw=true", "o/r")).toEqual({ ref: "abc123", path: "reports/x/a.mp4" });
    expect(repoMediaPath("https://raw.githubusercontent.com/o/r/abc/a.png", "o/r")).toEqual({ ref: "abc", path: "a.png" });
    expect(repoMediaPath("https://github.com/other/r/blob/abc/a.png", "o/r")).toBeNull();
    expect(repoMediaPath("https://evil.test/o/r/blob/abc/a.png", "o/r")).toBeNull();
  });
});
