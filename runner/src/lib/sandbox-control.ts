import { timingSafeEqual } from "node:crypto";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { OutgoingHttpHeaders } from "node:http";

const TOKEN_FILE = "sandbox-control.token";
const DEFAULT_INFO = "/tmp/gh-aw/agent/bsf/app.json";
const TOKEN = /^[0-9a-f]{64}$/;
const RUNNER_ADDRESSES = new Set(["host.docker.internal", "127.0.0.1", "localhost", "[::1]"]);

export function sandboxControlTokenFile(infoFile = DEFAULT_INFO): string {
  return join(dirname(infoFile), TOKEN_FILE);
}

export function sandboxControlHeaders(address: string, payload: string): OutgoingHttpHeaders | null {
  try {
    const url = new URL(address);
    if (url.protocol !== "http:" || url.username || url.password || !RUNNER_ADDRESSES.has(url.hostname)) return null;
    const token = readFileSync(sandboxControlTokenFile(), "utf8").trim();
    if (!TOKEN.test(token)) return null;
    return {
      authorization: `Bearer ${token}`,
      "content-type": "application/json",
      "content-length": Buffer.byteLength(payload),
    };
  } catch {
    return null;
  }
}

export function sandboxControlAuthorized(token: string, header: string | undefined): boolean {
  if (!TOKEN.test(token) || header === undefined || !header.startsWith("Bearer ")) return false;
  const received = header.slice("Bearer ".length);
  return TOKEN.test(received) && timingSafeEqual(Buffer.from(received, "hex"), Buffer.from(token, "hex"));
}
