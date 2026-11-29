import { afterEach, describe, expect, it, vi } from "vitest";
import { telemetryEnabled } from "./telemetry";

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("telemetry", () => {
  it("is off without a DSN and on with an https one", () => {
    vi.stubEnv("SENTRY_DSN", "");
    expect(telemetryEnabled()).toBe(false);
    vi.stubEnv("SENTRY_DSN", "https://key@o1.ingest.sentry.test/1");
    expect(telemetryEnabled()).toBe(true);
  });
});
