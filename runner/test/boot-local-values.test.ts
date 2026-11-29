/**
 * The boot's "values that only work on the person's computer" check.
 *
 * Purpose:
 *     Live setup on a Next.js app failed its boot because the recipe gave the
 *     app `NEXTAUTH_URL=http://127.0.0.1:3000`, the same text as the person's
 *     env file, and the check called that "not replaced". It was right: the
 *     app listens on 3000 in the sandbox. These tests pin the line between a
 *     loopback address the boot started and one that points at their machine.
 *
 * Exports:
 *     None. Vitest tests.
 */

import { describe, expect, it } from "vitest";
import { localValuesLeft, startedPorts } from "../src/commands/boot-checks.js";
import type { SandboxManifest } from "../src/commands/sandbox.js";

/** A recipe with only the fields these checks read. */
function recipe(appUrl: string | null, ports: readonly number[]): Pick<SandboxManifest, "app_url" | "services"> {
  return {
    app_url: appUrl,
    services: ports.map((port) => ({ name: `svc${port}`, image: "postgres:16-alpine", port, why: "test" })),
  };
}

describe("started ports", () => {
  it("are the app's port and each service's port", () => {
    expect([...startedPorts(recipe("http://127.0.0.1:3000/login", [5432, 6379]))].sort()).toEqual([3000, 5432, 6379]);
  });

  it("are only the services when there is no app URL or it has no port", () => {
    expect([...startedPorts(recipe(null, [5432]))]).toEqual([5432]);
    expect([...startedPorts(recipe("http://127.0.0.1/", []))]).toEqual([]);
  });
});

describe("local values left in the recipe", () => {
  const started = startedPorts(recipe("http://127.0.0.1:3000/", [5432]));

  it("does not flag a loopback address on the port the app listens on", () => {
    const value = "http://127.0.0.1:3000";
    expect(localValuesLeft({ NEXTAUTH_URL: value }, { NEXTAUTH_URL: value }, started)).toEqual([]);
    expect(localValuesLeft({ NEXTAUTH_URL: "http://localhost:3000" }, { NEXTAUTH_URL: "http://localhost:3000" }, started)).toEqual([]);
  });

  it("does not flag a database URL on a port the recipe starts a database on", () => {
    const value = "postgres://u:p@localhost:5432/app";
    expect(localValuesLeft({ DATABASE_URL: value }, { DATABASE_URL: value }, started)).toEqual([]);
  });

  it("flags a loopback address on a port nothing here started", () => {
    const value = "redis://localhost:6379";
    expect(localValuesLeft({ REDIS_URL: value }, { REDIS_URL: value }, started)).toEqual(["REDIS_URL"]);
  });

  it("flags a loopback address with no port, since nothing listens on the default", () => {
    const value = "http://localhost";
    expect(localValuesLeft({ API_URL: value }, { API_URL: value }, started)).toEqual(["API_URL"]);
  });

  it("flags a value with one started and one unstarted loopback address", () => {
    const value = "http://localhost:3000,http://localhost:9999";
    expect(localValuesLeft({ ORIGINS: value }, { ORIGINS: value }, started)).toEqual(["ORIGINS"]);
  });

  it("flags files on their disk and host.docker.internal whatever the port", () => {
    const secret = { KEY_FILE: "/Users/sam/keys/dev.pem", DB: "postgres://host.docker.internal:5432/app", WIN: "C:\\keys\\dev.pem" };
    expect(localValuesLeft(secret, secret, started)).toEqual(["DB", "KEY_FILE", "WIN"]);
  });

  it("does not flag a value the recipe replaced", () => {
    expect(localValuesLeft({ REDIS_URL: "redis://localhost:6379" }, { REDIS_URL: "redis://127.0.0.1:6380" }, started)).toEqual([]);
  });

  it("still flags every machine-only value when the caller does not know the started ports", () => {
    const value = "http://127.0.0.1:3000";
    expect(localValuesLeft({ NEXTAUTH_URL: value }, { NEXTAUTH_URL: value })).toEqual(["NEXTAUTH_URL"]);
  });
});
