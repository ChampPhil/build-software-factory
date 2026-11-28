import { afterEach, describe, expect, it, vi } from "vitest";
import { sendInvoiceEmail } from "./email";
import type { Invoice } from "./invoices";

const invoice: Invoice = {
  id: 4,
  number: "INV-1004",
  customerName: "Northwind Traders",
  customerEmail: "ap@northwind.test",
  status: "draft",
  amountCents: 32000,
  currency: "usd",
  dueOn: "2026-12-15",
  sentAt: null,
};

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe("invoice email", () => {
  it("prints instead of sending when the transport is log", async () => {
    vi.stubEnv("EMAIL_TRANSPORT", "log");
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const fetcher = vi.fn();
    const sent = await sendInvoiceEmail(invoice, fetcher as unknown as typeof fetch);
    expect(sent).toEqual({ transport: "log", recipient: "ap@northwind.test", subject: "Invoice INV-1004 for $320.00" });
    expect(fetcher).not.toHaveBeenCalled();
  });

  it("posts to Resend with the key and fails loudly on a refusal", async () => {
    vi.stubEnv("EMAIL_TRANSPORT", "resend");
    vi.stubEnv("RESEND_API_KEY", "re_test_key");
    const ok = vi.fn().mockResolvedValue(new Response("{}", { status: 200 }));
    await sendInvoiceEmail(invoice, ok as unknown as typeof fetch);
    const [url, init] = ok.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("https://api.resend.com/emails");
    expect((init.headers as Record<string, string>).Authorization).toBe("Bearer re_test_key");

    const refused = vi.fn().mockResolvedValue(new Response("no", { status: 401 }));
    await expect(sendInvoiceEmail(invoice, refused as unknown as typeof fetch)).rejects.toThrow(/401/);
  });
});
