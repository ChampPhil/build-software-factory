import { describe, expect, it } from "vitest";
import { plainStoredReason } from "@bsf/shared";

describe("plainStoredReason", () => {
  it("keeps a plain sentence", () => {
    expect(plainStoredReason("The sandbox could not start. Reply here to try again.")).toBe("The sandbox could not start. Reply here to try again.");
  });
  it("removes markdown marks", () => {
    expect(plainStoredReason("**Stopped** because `the check` failed")).toBe("Stopped because the check failed.");
  });
  it("never shows a raw command or the password inside it", () => {
    const raw = "Command failed: docker run -d --rm --name bsf-svc-postgres-x -p 127.0.0.1:5432:5432 -e POSTGRES_USER=app -e POSTGRES_PASSWORD=hunter2 postgres:16";
    const out = plainStoredReason(raw);
    expect(out).not.toContain("docker");
    expect(out).not.toContain("hunter2");
    expect(out).toMatch(/sandbox failed/);
  });
  it("replaces very long text", () => {
    expect(plainStoredReason("word ".repeat(200))).toMatch(/sandbox failed/);
  });
});
