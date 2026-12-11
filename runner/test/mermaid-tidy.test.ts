import { describe, it, expect } from "vitest";
import { tidyMermaid } from "@bsf/shared";

// The two diagrams the briefer wrote for a real request. Mermaid could not read them.
const CRAWL = `flowchart TD
  A[Crawl ends: extract_done] --> B[decide_onboarding_next_path_after_crawl]
  B --> C{Workspace unclaimed?}
  C -- no --> D[/autopilots]
  C -- yes --> E{Already waitlisted_at?}
  E -- yes --> F[/waitlist]
  E -- no --> G{customer_workspace_waitlist_is_full?}
  G -- no --> D
  G -- yes --> H[Stamp waitlisted_at]
  H --> F`;
const KEPT = `flowchart LR
  A[Browser call] --> B[resolve_customer_workspace_for_caller]
  B -->|waitlisted_at set| C[403 customer_workspace_waitlisted]
  C --> D[fetchOurRoute fires window event]
  D --> E[WaitlistRefusalRedirect]
  E --> F[/waitlist]
  F --> G[POST /customer-workspaces/waitlist]
  G --> H[customer_workspace_waitlist_entries]`;

describe("tidyMermaid", () => {
  it("quotes a label that starts with a slash, which Mermaid reads as the start of a slanted box", () => {
    const out = tidyMermaid(CRAWL);
    expect(out).toContain('D["/autopilots"]');
    expect(out).toContain('F["/waitlist"]');
  });

  it("quotes a label that holds a slash inside it, and leaves the rest of the line alone", () => {
    const out = tidyMermaid(KEPT);
    expect(out).toContain('G["POST /customer-workspaces/waitlist"]');
    expect(out).toContain("B -->|waitlisted_at set| C[403 customer_workspace_waitlisted]");
    expect(out).toContain("A[Browser call] --> B[resolve_customer_workspace_for_caller]");
  });

  it("leaves labels that are safe exactly as written", () => {
    const out = tidyMermaid(CRAWL);
    expect(out).toContain("A[Crawl ends: extract_done]");
    expect(out).toContain("C{Workspace unclaimed?}");
    expect(out).toContain("H[Stamp waitlisted_at]");
  });

  it("changes nothing more when run again", () => {
    for (const src of [CRAWL, KEPT]) expect(tidyMermaid(tidyMermaid(src))).toBe(tidyMermaid(src));
  });

  it("returns a diagram with nothing to fix byte for byte, and any other kind of diagram untouched", () => {
    const fine = "flowchart TD\n  A[Start] --> B{Is it ok?}\n  B -- yes --> C((Done))\n  B -- no --> D[[Subroutine]]";
    expect(tidyMermaid(fine)).toBe(fine);
    const seq = "sequenceDiagram\n  User->>Page: opens /waitlist (twice)\n  Page-->>User: [/ok]";
    expect(tidyMermaid(seq)).toBe(seq);
    expect(tidyMermaid("")).toBe("");
  });

  it("keeps a real slanted box, and the double shapes", () => {
    const shapes = "flowchart TD\n  A[/input/] --> B[\\output\\]\n  C((circle)) --> D{{hex}} --> E([stadium]) --> F[(db)]";
    expect(tidyMermaid(shapes)).toBe(shapes);
  });

  it("quotes round-bracket labels with brackets inside, and escapes a quote", () => {
    expect(tidyMermaid("flowchart TD\n  A(call fn(x)) --> B")).toBe('flowchart TD\n  A("call fn(x)") --> B');
    expect(tidyMermaid('flowchart TD\n  A[say "hi" now] --> B')).toBe('flowchart TD\n  A["say #quot;hi#quot; now"] --> B');
  });

  it("does not read the words of an edge label as a node", () => {
    const src = "flowchart TD\n  A -- calls load(x) --> B\n  A -->|call f(y)| C";
    expect(tidyMermaid(src)).toBe(src);
  });

  it("leaves a graph keyword and a comment line, and works with a front-matter title", () => {
    const src = "---\ntitle: T\n---\ngraph TD\n  %% note: [/skip]\n  A[/x] --> B";
    expect(tidyMermaid(src)).toBe('---\ntitle: T\n---\ngraph TD\n  %% note: [/skip]\n  A["/x"] --> B');
  });
});
