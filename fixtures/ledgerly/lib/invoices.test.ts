import { describe, expect, it } from "vitest";
import { canPay, canSend, exportable, isOverdue, outstandingCents, toCsv, type Invoice } from "./invoices";

function invoice(over: Partial<Invoice>): Invoice {
  return {
    id: 1,
    number: "INV-1",
    customerName: "Northwind Traders",
    customerEmail: "ap@northwind.test",
    status: "sent",
    amountCents: 1000,
    currency: "usd",
    dueOn: "2026-12-01",
    sentAt: "2026-11-10T15:00:00.000Z",
    ...over,
  };
}

const all = [
  invoice({ id: 1, number: "INV-1001", status: "sent", amountCents: 125000 }),
  invoice({ id: 2, number: "INV-1002", status: "paid", amountCents: 48000 }),
  invoice({ id: 3, number: "INV-1004", status: "draft", amountCents: 32000, sentAt: null }),
  invoice({ id: 4, number: "INV-1005", status: "void", amountCents: 15000 }),
];

describe("invoices", () => {
  it("exports only what a customer received", () => {
    expect(exportable(all).map((inv) => inv.number)).toEqual(["INV-1001", "INV-1002"]);
  });

  it("counts only unpaid sent invoices as outstanding", () => {
    expect(outstandingCents(all)).toBe(125000);
  });

  it("calls a sent invoice overdue after its due date, never a paid one", () => {
    expect(isOverdue(invoice({ dueOn: "2026-11-01" }), "2026-11-28")).toBe(true);
    expect(isOverdue(invoice({ dueOn: "2026-12-01" }), "2026-11-28")).toBe(false);
    expect(isOverdue(invoice({ status: "paid", dueOn: "2026-11-01" }), "2026-11-28")).toBe(false);
  });

  it("only sends drafts and only takes payment for sent invoices", () => {
    expect(canSend(invoice({ status: "draft" }))).toBe(true);
    expect(canSend(invoice({ status: "sent" }))).toBe(false);
    expect(canPay(invoice({ status: "sent" }))).toBe(true);
    expect(canPay(invoice({ status: "void" }))).toBe(false);
  });

  it("writes a header and one row per exported invoice, quoting commas", () => {
    const csv = toCsv([...all, invoice({ id: 9, number: "INV-1009", customerName: "Globex, Inc.", amountCents: 9900 })]);
    const lines = csv.trim().split("\n");
    expect(lines[0]).toBe("number,customer,status,amount,currency,due_on");
    expect(lines).toHaveLength(4);
    expect(lines[3]).toBe('INV-1009,"Globex, Inc.",sent,99.00,usd,2026-12-01');
    expect(csv).not.toContain("INV-1004");
  });
});
