import { query } from "./db";
import type { Invoice, InvoiceStatus } from "./invoices";

interface InvoiceRow {
  id: number;
  number: string;
  customer_name: string;
  customer_email: string;
  status: InvoiceStatus;
  amount_cents: number;
  currency: string;
  due_on: string;
  sent_at: Date | null;
}

const SELECT = `
  SELECT i.id, i.number, c.name AS customer_name, c.email AS customer_email, i.status,
         i.amount_cents, i.currency, to_char(i.due_on, 'YYYY-MM-DD') AS due_on, i.sent_at
    FROM invoices i JOIN customers c ON c.id = i.customer_id`;

function toInvoice(row: InvoiceRow): Invoice {
  return {
    id: row.id,
    number: row.number,
    customerName: row.customer_name,
    customerEmail: row.customer_email,
    status: row.status,
    amountCents: row.amount_cents,
    currency: row.currency,
    dueOn: row.due_on,
    sentAt: row.sent_at === null ? null : row.sent_at.toISOString(),
  };
}

/** Every invoice of one org, newest number first. */
export async function listInvoices(orgId: number): Promise<Invoice[]> {
  const rows = await query<InvoiceRow>(`${SELECT} WHERE i.org_id = $1 ORDER BY i.number DESC`, [orgId]);
  return rows.map(toInvoice);
}

/** One invoice, or null when it does not exist in this org. */
export async function getInvoice(orgId: number, id: number): Promise<Invoice | null> {
  const rows = await query<InvoiceRow>(`${SELECT} WHERE i.org_id = $1 AND i.id = $2`, [orgId, id]);
  return rows[0] === undefined ? null : toInvoice(rows[0]);
}

/** Mark a draft as sent. Returns false when it was not a draft. */
export async function markSent(orgId: number, id: number): Promise<boolean> {
  const rows = await query<{ id: number }>(
    "UPDATE invoices SET status = 'sent', sent_at = now() WHERE org_id = $1 AND id = $2 AND status = 'draft' RETURNING id",
    [orgId, id],
  );
  return rows.length === 1;
}

/** Record a completed Stripe checkout and mark the invoice paid. Safe to call twice for one session. */
export async function recordPayment(invoiceId: number, sessionId: string, amountCents: number): Promise<void> {
  await query(
    "INSERT INTO payments (invoice_id, stripe_session_id, amount_cents) VALUES ($1, $2, $3) ON CONFLICT (stripe_session_id) DO NOTHING",
    [invoiceId, sessionId, amountCents],
  );
  await query("UPDATE invoices SET status = 'paid' WHERE id = $1 AND status = 'sent'", [invoiceId]);
}

/** Keep a record of every invoice email, whichever transport sent it. */
export async function logEmail(invoiceId: number, recipient: string, subject: string, transport: string): Promise<void> {
  await query("INSERT INTO email_log (invoice_id, recipient, subject, transport) VALUES ($1, $2, $3, $4)", [invoiceId, recipient, subject, transport]);
}

/** Look up a user for sign-in. */
export async function findUserByEmail(email: string): Promise<{ id: number; orgId: number; name: string; passwordHash: string } | null> {
  const rows = await query<{ id: number; org_id: number; name: string; password_hash: string }>(
    "SELECT id, org_id, name, password_hash FROM users WHERE email = $1",
    [email.toLowerCase()],
  );
  const row = rows[0];
  return row === undefined ? null : { id: row.id, orgId: row.org_id, name: row.name, passwordHash: row.password_hash };
}
