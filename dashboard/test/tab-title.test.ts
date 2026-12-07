import { describe, expect, it } from "vitest";
import { tabTitle } from "../lib/tab-title";

describe("tab title", () => {
  it("puts the count first, then the repository, then the page", () => {
    expect(tabTitle("acme/vibecoding-for-marketing", "(1) Briefing")).toBe("(1) vibecoding-for-marketing · Briefing");
    expect(tabTitle("acme/vibecoding-for-marketing", "Runs")).toBe("vibecoding-for-marketing · Runs");
  });
  it("names the product when no repository is connected", () => {
    expect(tabTitle(null, "Briefing")).toBe("Software Factory · Briefing");
  });
  it("keeps a request's own title after the repository", () => {
    expect(tabTitle("a/b", "#71 Update the loading screens")).toBe("b · #71 Update the loading screens");
  });
});
