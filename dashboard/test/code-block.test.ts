import { createElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import ReactMarkdown from "react-markdown";
import rehypeHighlight from "rehype-highlight";
import remarkGfm from "remark-gfm";
import { describe, expect, it } from "vitest";
import { codeLanguage, nodeText } from "../lib/code-block";

/** Runs the chat's own markdown pipeline and reports what each code block looks like to its renderer. */
function blocks(markdown: string): { lang: string; text: string }[] {
  const seen: { lang: string; text: string }[] = [];
  const code = ({ className, children }: { className?: string | undefined; children?: ReactNode }) => {
    seen.push({ lang: codeLanguage(className), text: nodeText(children) });
    return null;
  };
  renderToStaticMarkup(createElement(ReactMarkdown, { remarkPlugins: [remarkGfm], rehypePlugins: [rehypeHighlight], components: { code } }, markdown));
  return seen;
}

describe("code blocks in the chat, after the highlighter", () => {
  it("still knows a diagram is a diagram, with its whole text", () => {
    const [b] = blocks("```mermaid\nflowchart LR\n  A[Cart] --> B[Checkout]\n```");
    expect(b?.lang).toBe("mermaid");
    expect(b?.text).toContain("A[Cart] --> B[Checkout]");
  });

  it("still knows a mockup is a mockup, with its whole code", () => {
    const [b] = blocks("```jsx-artifact\nexport default function App() { return <b>hi</b>; }\n```");
    expect(b?.lang).toBe("jsx-artifact");
    expect(b?.text).toBe("export default function App() { return <b>hi</b>; }\n");
  });

  it("gives the plain text of highlighted code, so Copy copies it", () => {
    const [b] = blocks("```js\nconst total = price * 2;\n```");
    expect(b?.lang).toBe("js");
    expect(b?.text).toBe("const total = price * 2;\n");
  });

  it("reads the language wherever it sits in the class list", () => {
    expect(codeLanguage("hljs language-mermaid")).toBe("mermaid");
    expect(codeLanguage("language-TSX-artifact")).toBe("tsx-artifact");
    expect(codeLanguage(undefined)).toBe("");
  });
});
