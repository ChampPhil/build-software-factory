// Demo data for local development and CI. Idempotent: it clears the demo
// org and writes it again. The demo login is printed at the end.
import { randomBytes, scryptSync } from "node:crypto";
import pg from "pg";

const url = process.env.DATABASE_URL;
if (!url) {
  console.error("DATABASE_URL is not set");
  process.exit(1);
}

const DEMO_EMAIL = "alice@acme.test";
const DEMO_PASSWORD = "ledgerly-demo-pass";

function hashPassword(password) {
  const salt = randomBytes(16).toString("hex");
  const hash = scryptSync(password, salt, 32).toString("hex");
  return `scrypt$${salt}$${hash}`;
}

const client = new pg.Client({ connectionString: url });
await client.connect();
try {
  await client.query("BEGIN");
  await client.query("DELETE FROM orgs WHERE name = 'Acme Studio'");
  const org = (await client.query("INSERT INTO orgs (name) VALUES ('Acme Studio') RETURNING id")).rows[0].id;
  await client.query(
    "INSERT INTO users (org_id, email, name, password_hash) VALUES ($1, $2, $3, $4)",
    [org, DEMO_EMAIL, "Alice Moreno", hashPassword(DEMO_PASSWORD)],
  );
  const customers = [];
  for (const [name, email] of [
    ["Northwind Traders", "ap@northwind.test"],
    ["Globex Corporation", "billing@globex.test"],
    ["Initech", "accounts@initech.test"],
  ]) {
    customers.push((await client.query("INSERT INTO customers (org_id, name, email) VALUES ($1, $2, $3) RETURNING id", [org, name, email])).rows[0].id);
  }
  const invoices = [
    ["INV-1001", customers[0], "sent", 125000, "2026-12-01", true],
    ["INV-1002", customers[1], "paid", 48000, "2026-11-15", true],
    ["INV-1003", customers[2], "sent", 9900, "2026-11-20", true],
    ["INV-1004", customers[0], "draft", 32000, "2026-12-15", false],
    ["INV-1005", customers[1], "void", 15000, "2026-11-01", true],
    ["INV-1006", customers[2], "draft", 210000, "2027-01-05", false],
  ];
  for (const [number, customer, status, amount, due, sent] of invoices) {
    await client.query(
      "INSERT INTO invoices (org_id, customer_id, number, status, amount_cents, due_on, sent_at) VALUES ($1, $2, $3, $4, $5, $6, $7)",
      [org, customer, number, status, amount, due, sent ? new Date("2026-11-10T15:00:00Z") : null],
    );
  }
  await client.query("COMMIT");
  console.log(`seeded Acme Studio: 3 customers, ${invoices.length} invoices. Sign in as ${DEMO_EMAIL} / ${DEMO_PASSWORD}`);
} catch (err) {
  await client.query("ROLLBACK");
  throw err;
} finally {
  await client.end();
}
