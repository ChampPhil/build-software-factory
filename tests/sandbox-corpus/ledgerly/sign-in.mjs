// Sign in the seeded demo user through the app's own credentials endpoint
// and print the session cookie in the sign-in format.
//
// Laid over the fixture at .factory/sandbox/sign-in.mjs by the corpus test.
// The demo user is the one scripts/seed.mjs writes; nothing here is a real
// credential.

const base = process.env.NEXTAUTH_URL ?? "http://127.0.0.1:3000";

/**
 * Every `name=value` pair from a response's Set-Cookie headers.
 *
 * res: the response.
 */
function cookiesOf(res) {
  return res.headers.getSetCookie().map((line) => {
    const [pair] = line.split(";");
    const at = pair.indexOf("=");
    return { name: pair.slice(0, at).trim(), value: pair.slice(at + 1).trim() };
  });
}

const csrfRes = await fetch(`${base}/api/auth/csrf`);
const { csrfToken } = await csrfRes.json();
const jar = cookiesOf(csrfRes);
const res = await fetch(`${base}/api/auth/callback/credentials`, {
  method: "POST",
  redirect: "manual",
  headers: {
    "content-type": "application/x-www-form-urlencoded",
    cookie: jar.map((c) => `${c.name}=${c.value}`).join("; "),
  },
  body: new URLSearchParams({ csrfToken, email: "alice@acme.test", password: "ledgerly-demo-pass", json: "true" }),
});
const session = cookiesOf(res).filter((c) => c.name.includes("session-token"));
if (session.length === 0) {
  console.error(`no session cookie: the credentials callback answered ${res.status}`);
  process.exit(1);
}
console.log(JSON.stringify({ cookies: session.map((c) => ({ ...c, path: "/", httpOnly: true, sameSite: "Lax" })) }));
