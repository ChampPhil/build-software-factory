/**
 * Installation tokens for the factory's GitHub App, minted in-process.
 *
 * Every other token the factory uses is minted by a workflow step
 * (actions/create-github-app-token), and lives an hour. The live reporter runs
 * beside an agent for up to 75 minutes, so it mints its own and mints again
 * before the hour is up. The private key reaches it on stdin and is held in
 * memory only: never in an environment variable, never in a file, and never
 * in the agent's container.
 */
import { createSign } from "node:crypto";

export interface MintedToken {
  readonly token: string;
  /** When GitHub says it expires. */
  readonly expiresAt: Date;
}

const API = "https://api.github.com";

function b64url(data: string | Buffer): string {
  return Buffer.from(data).toString("base64").replace(/=+$/, "").replace(/\+/g, "-").replace(/\//g, "_");
}

/** A ten-minute App JWT; `iss` may be the App's client id or its numeric id. */
export function appJwt(issuer: string, privateKeyPem: string, now: Date = new Date()): string {
  const iat = Math.floor(now.getTime() / 1000) - 60;
  const header = b64url(JSON.stringify({ alg: "RS256", typ: "JWT" }));
  const payload = b64url(JSON.stringify({ iat, exp: iat + 540, iss: issuer }));
  const signer = createSign("RSA-SHA256");
  signer.update(`${header}.${payload}`);
  return `${header}.${payload}.${b64url(signer.sign(privateKeyPem))}`;
}

/**
 * Mint a token scoped to one repository and the permissions named.
 *
 * @param repo - owner/name
 * @param permissions - e.g. `{ checks: "write", issues: "write" }`
 */
export async function mintInstallationToken(
  issuer: string,
  privateKeyPem: string,
  repo: string,
  permissions: Readonly<Record<string, "read" | "write">>,
  fetchFn: typeof fetch = fetch,
): Promise<MintedToken> {
  const jwt = appJwt(issuer, privateKeyPem);
  const headers = { authorization: `Bearer ${jwt}`, accept: "application/vnd.github+json", "user-agent": "bsf-live" };
  const inst = await fetchFn(`${API}/repos/${repo}/installation`, { headers });
  if (!inst.ok) throw new Error(`the App is not installed on ${repo} (HTTP ${inst.status})`);
  const { id } = (await inst.json()) as { id: number };
  const name = repo.split("/")[1] ?? repo;
  const res = await fetchFn(`${API}/app/installations/${id}/access_tokens`, {
    method: "POST",
    headers: { ...headers, "content-type": "application/json" },
    body: JSON.stringify({ repositories: [name], permissions }),
  });
  if (!res.ok) throw new Error(`could not mint a token for ${repo} (HTTP ${res.status})`);
  const body = (await res.json()) as { token: string; expires_at: string };
  return { token: body.token, expiresAt: new Date(body.expires_at) };
}

/** A token source that mints again ten minutes before the current one expires. */
export function tokenSource(mint: () => Promise<MintedToken>, now: () => Date = () => new Date()): () => Promise<string> {
  let current: MintedToken | null = null;
  return async () => {
    if (current === null || current.expiresAt.getTime() - now().getTime() < 10 * 60 * 1000) current = await mint();
    return current.token;
  };
}
