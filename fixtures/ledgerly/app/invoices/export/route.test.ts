import { beforeEach, describe, expect, it, vi } from "vitest";

const getServerSession = vi.fn();
const listInvoices = vi.fn();

vi.mock("next-auth", () => ({ getServerSession }));
vi.mock("@/lib/auth", () => ({ authOptions: {} }));
vi.mock("@/lib/invoice-repo", () => ({ listInvoices }));

const { GET } = await import("./route");

beforeEach(() => {
  getServerSession.mockReset();
  listInvoices.mockReset();
});

describe("GET /invoices/export", () => {
  it("refuses a visitor who is not signed in", async () => {
    getServerSession.mockResolvedValue(null);
    const res = await GET();
    expect(res.status).toBe(401);
    expect(listInvoices).not.toHaveBeenCalled();
  });

  it("downloads the signed-in org's sent and paid invoices", async () => {
    getServerSession.mockResolvedValue({ user: { orgId: 7 } });
    listInvoices.mockResolvedValue([
      { id: 1, number: "INV-1001", customerName: "Northwind", customerEmail: "a@n.test", status: "sent", amountCents: 125000, currency: "usd", dueOn: "2026-12-01", sentAt: null },
      { id: 2, number: "INV-1004", customerName: "Northwind", customerEmail: "a@n.test", status: "draft", amountCents: 32000, currency: "usd", dueOn: "2026-12-15", sentAt: null },
    ]);
    const res = await GET();
    expect(listInvoices).toHaveBeenCalledWith(7);
    expect(res.headers.get("content-type")).toContain("text/csv");
    expect(res.headers.get("content-disposition")).toMatch(/invoices-\d{4}-\d{2}-\d{2}\.csv/);
    const body = await res.text();
    expect(body).toContain("INV-1001");
    expect(body).not.toContain("INV-1004");
  });
});
