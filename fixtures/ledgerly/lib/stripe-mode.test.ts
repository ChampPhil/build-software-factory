import { describe, expect, it } from "vitest";
import { stripeMode } from "./stripe-mode";

describe("stripe mode", () => {
  it("reads the mode from the publishable key", () => {
    expect(stripeMode(undefined)).toBe("missing");
    expect(stripeMode("")).toBe("missing");
    expect(stripeMode("pk_test_abc")).toBe("test");
    expect(stripeMode("pk_live_abc")).toBe("live");
  });
});
