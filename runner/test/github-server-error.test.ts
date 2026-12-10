import { describe, expect, it } from "vitest";
import { safeToRepeat, transientServerError } from "../src/lib/github.js";

describe("GitHub's own server errors", () => {
  it("are told apart from every other answer", () => {
    expect(transientServerError("gh: Server Error (HTTP 500)")).toBe(true);
    expect(transientServerError("HTTP 502: Bad Gateway")).toBe(true);
    expect(transientServerError("gh: Not Found (HTTP 404)")).toBe(false);
    expect(transientServerError("API rate limit exceeded (HTTP 403)")).toBe(false);
  });

  it("are asked again only for a request that gives the same result the second time", () => {
    expect(safeToRepeat(["api", "repos/o/r/pulls/1"])).toBe(true);
    expect(safeToRepeat(["api", "-X", "PUT", "repos/o/r/pulls/1/merge"])).toBe(true);
    expect(safeToRepeat(["api", "--method", "DELETE", "x"])).toBe(true);
    expect(safeToRepeat(["api", "-X", "POST", "repos/o/r/issues/1/comments"])).toBe(false);
    expect(safeToRepeat(["api", "repos/o/r/issues/1/comments", "-f", "body=x"])).toBe(false);
  });
});
