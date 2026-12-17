import { describe, expect, it } from "vitest";
import { foldFeedLines } from "@bsf/shared";

describe("a feed stored with every growing piece shows each sentence once", () => {
  it("folds Back / Backend complete / the whole sentence into one line", () => {
    const lines = ["Back", "Backend complete", "Backend complete, now the page."].map((text) => ({ at: "t", kind: "say", text }));
    expect(foldFeedLines(lines).map((l) => l.text)).toEqual(["Backend complete, now the page."]);
  });
  it("leaves different kinds and different sentences alone", () => {
    const lines = [
      { at: "t", kind: "say", text: "One." },
      { at: "t", kind: "stage", text: "One. more" },
      { at: "t", kind: "say", text: "Two." },
    ];
    expect(foldFeedLines(lines)).toHaveLength(3);
  });
});
