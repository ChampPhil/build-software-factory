import type { Invoice } from "./invoices";
import { formatMoney } from "./money";

export interface SentEmail {
  transport: "log" | "resend";
  recipient: string;
  subject: string;
}

/**
 * Email an invoice to its customer. With EMAIL_TRANSPORT=log the email is
 * printed instead of sent, which is what local development uses.
 *
 * invoice: the invoice being sent.
 * fetcher: injectable for tests.
 */
export async function sendInvoiceEmail(invoice: Invoice, fetcher: typeof fetch = fetch): Promise<SentEmail> {
  const subject = `Invoice ${invoice.number} for ${formatMoney(invoice.amountCents, invoice.currency)}`;
  if ((process.env.EMAIL_TRANSPORT ?? "resend") === "log") {
    console.warn(`[email] to=${invoice.customerEmail} subject="${subject}"`);
    return { transport: "log", recipient: invoice.customerEmail, subject };
  }
  const key = process.env.RESEND_API_KEY;
  if (!key) throw new Error("RESEND_API_KEY is not set");
  const res = await fetcher("https://api.resend.com/emails", {
    method: "POST",
    headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
    body: JSON.stringify({
      from: process.env.EMAIL_FROM ?? "billing@ledgerly.test",
      to: invoice.customerEmail,
      subject,
      text: `Your invoice ${invoice.number} is due on ${invoice.dueOn}.`,
    }),
  });
  if (!res.ok) throw new Error(`Resend refused the email: ${res.status}`);
  return { transport: "resend", recipient: invoice.customerEmail, subject };
}
