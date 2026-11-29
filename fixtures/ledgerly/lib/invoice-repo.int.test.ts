// Runs against a real Postgres when DATABASE_URL is set (CI starts one).
// Expects `npm run db:reset` to have run first.
import { afterAll, describe, expect, it } from "vitest";
import { db } from "./db";
import { findUserByEmail, getInvoice, listInvoices, markSent } from "./invoice-repo";
import { verifyPassword } from "./password";

const hasDb = Boolean(process.env.DATABASE_URL);

describe.skipIf(!hasDb)("invoice repository against Postgres", () => {
  afterAll(async () => {
    await db().end();
  });

  it("finds the seeded user and checks the demo password", async () => {
    const user = await findUserByEmail("Alice@Acme.test");
    expect(user?.name).toBe("Alice Moreno");
    expect(verifyPassword("ledgerly-demo-pass", user?.passwordHash ?? "")).toBe(true);
  });

  it("lists the seeded invoices and sends a draft exactly once", async () => {
    const user = await findUserByEmail("alice@acme.test");
    const invoices = await listInvoices(user!.orgId);
    expect(invoices.map((inv) => inv.number)).toContain("INV-1006");
    const draft = invoices.find((inv) => inv.number === "INV-1006")!;
    expect(await markSent(user!.orgId, draft.id)).toBe(true);
    expect(await markSent(user!.orgId, draft.id)).toBe(false);
    expect((await getInvoice(user!.orgId, draft.id))?.status).toBe("sent");
  });
});
