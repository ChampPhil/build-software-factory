import { describe, expect, it } from "vitest";
import { billingFromSettings } from "../lib/settings";

describe("the plan is read in one place", () => {
  it("knows a subscription, Copilot credits and an API key", () => {
    expect(billingFromSettings("harness:\n  auth: subscription\n")).toBe("subscription");
    expect(billingFromSettings("harness:\n  driver: copilot\n")).toBe("credits");
    expect(billingFromSettings("harness:\n  driver: copilot\n  auth: api_key\n")).toBe("api_key");
    expect(billingFromSettings("harness:\n  driver: antigravity\n  auth: self_hosted\n")).toBe("subscription");
    expect(billingFromSettings(null)).toBe("api_key");
  });
});
