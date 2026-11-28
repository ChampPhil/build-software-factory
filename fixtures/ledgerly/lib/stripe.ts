import Stripe from "stripe";
import type { Invoice } from "./invoices";

let client: Stripe | null = null;

/** The Stripe client. Created on first use so pages that never charge do not need a key. */
export function stripe(): Stripe {
  if (client === null) {
    const key = process.env.STRIPE_SECRET_KEY;
    if (!key) throw new Error("STRIPE_SECRET_KEY is not set");
    client = new Stripe(key);
  }
  return client;
}

/**
 * Start a hosted checkout for one invoice and return the URL to send the customer to.
 *
 * invoice: a sent invoice.
 * baseUrl: where Stripe sends the customer back, normally NEXTAUTH_URL.
 */
export async function createCheckout(invoice: Invoice, baseUrl: string): Promise<string> {
  const session = await stripe().checkout.sessions.create({
    mode: "payment",
    customer_email: invoice.customerEmail,
    client_reference_id: String(invoice.id),
    line_items: [{
      quantity: 1,
      price_data: { currency: invoice.currency, unit_amount: invoice.amountCents, product_data: { name: `Invoice ${invoice.number}` } },
    }],
    success_url: `${baseUrl}/invoices/${invoice.id}?paid=1`,
    cancel_url: `${baseUrl}/invoices/${invoice.id}`,
  });
  if (!session.url) throw new Error("Stripe returned no checkout URL");
  return session.url;
}
