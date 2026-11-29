import { describe, expect, it } from "vitest";
import { hashPassword, verifyPassword } from "./password";

describe("passwords", () => {
  it("verifies the password it hashed and nothing else", () => {
    const stored = hashPassword("ledgerly-demo-pass");
    expect(stored.startsWith("scrypt$")).toBe(true);
    expect(verifyPassword("ledgerly-demo-pass", stored)).toBe(true);
    expect(verifyPassword("wrong", stored)).toBe(false);
  });

  it("never matches an unknown hash format", () => {
    expect(verifyPassword("x", "bcrypt$abc$def")).toBe(false);
    expect(verifyPassword("x", "")).toBe(false);
  });
});
