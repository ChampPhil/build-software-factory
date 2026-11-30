import { describe, it, expect } from "vitest";
import nacl from "tweetnacl";
import { cleanEnvText, sealEnv } from "../lib/secret";

describe("dashboard env secret sealing (F-11)", () => {
  it("strips blank lines, comments, and non-settings while keeping multi-line quoted values", () => {
    const raw = [
      "# Top comment",
      "",
      "   # Indented comment",
      "not-an-assignment",
      "FOO=bar",
      "export BAZ=qux",
      'PEM_KEY="-----BEGIN PRIVATE KEY-----',
      "# comment-looking line inside PEM",
      "MIIEvgIBADANBgkqhkiG9w0BAQEFAASCBKgw",
      '-----END PRIVATE KEY-----"',
      "",
      "LAST=ok",
    ].join("\r\n");

    const cleaned = cleanEnvText(raw);
    expect(cleaned).toBe(
      [
        "FOO=bar",
        "export BAZ=qux",
        'PEM_KEY="-----BEGIN PRIVATE KEY-----',
        "# comment-looking line inside PEM",
        "MIIEvgIBADANBgkqhkiG9w0BAQEFAASCBKgw",
        '-----END PRIVATE KEY-----"',
        "LAST=ok",
        "",
      ].join("\n"),
    );
  });

  it("returns empty string when input has only comments and whitespace", () => {
    expect(cleanEnvText("# only a comment\n\n   \n")).toBe("");
  });

  it("seals cleaned env text without comments or blank lines into a libsodium sealed box", () => {
    const pair = nacl.box.keyPair();
    const pubB64 = Buffer.from(pair.publicKey).toString("base64");
    const raw = "# comment\n\nAPI_KEY=sk_test_123\n\n# another\nDB_URL=postgres://localhost/app\n";
    const expectedClean = "API_KEY=sk_test_123\nDB_URL=postgres://localhost/app\n";
    const sealedB64 = sealEnv(raw, pubB64);
    const sealedBytes = Buffer.from(sealedB64, "base64");
    // libsodium sealed box overhead is exactly 48 bytes (32B ephemeral pubkey + 16B Poly1305 tag).
    expect(sealedBytes.length).toBe(Buffer.byteLength(expectedClean, "utf8") + 48);
  });
});
