import { describe, expect, it } from "vitest";
import { buildSandboxSrcDoc } from "@/components/jsx-sandbox";

describe("JSX sandbox srcDoc security", () => {
  it("enforces default-src 'none' CSP and escapes closing script tags", () => {
    const html = buildSandboxSrcDoc({
      id: "w-1",
      code: 'export default function App() { return <div></script>Hello</div>; }',
      runtimeJs: "window.__BSF_SANDBOX__ = {};",
      themeVars: { "--paper": "#ffffff", "--ink": "#111111" },
    });
    expect(html).toContain("default-src 'none'");
    expect(html).not.toContain("connect-src");
    expect(html).toContain("<\\/script>");
    expect(html).toContain("--paper:#ffffff;");
  });
});
