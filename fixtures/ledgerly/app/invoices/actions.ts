"use server";

import { redirect } from "next/navigation";
import { requireUser } from "@/lib/auth";
import { sendInvoiceEmail } from "@/lib/email";
import { getInvoice, logEmail, markSent } from "@/lib/invoice-repo";
import { createCheckout } from "@/lib/stripe";

/** Mark a draft as sent and email it to the customer. */
export async function sendInvoice(form: FormData): Promise<void> {
  const user = await requireUser();
  const id = Number(form.get("id"));
  const invoice = await getInvoice(user.orgId, id);
  if (invoice === null) throw new Error("invoice not found");
  if (!(await markSent(user.orgId, id))) throw new Error(`invoice ${invoice.number} is not a draft`);
  const email = await sendInvoiceEmail(invoice);
  await logEmail(id, email.recipient, email.subject, email.transport);
  redirect(`/invoices/${id}?sent=1`);
}

/** Send the customer to a Stripe checkout for this invoice. */
export async function payInvoice(form: FormData): Promise<void> {
  const user = await requireUser();
  const invoice = await getInvoice(user.orgId, Number(form.get("id")));
  if (invoice === null) throw new Error("invoice not found");
  const url = await createCheckout(invoice, process.env.NEXTAUTH_URL ?? "http://localhost:3000");
  redirect(url);
}
