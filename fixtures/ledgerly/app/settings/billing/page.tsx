import { requireUser } from "@/lib/auth";
import { PublishableKey } from "./PublishableKey";

export const dynamic = "force-dynamic";

export default async function BillingSettings() {
  const user = await requireUser();
  return (
    <section>
      <h1>Billing</h1>
      <p>Signed in as {user.email}. Customers pay invoices through Stripe Checkout.</p>
      <PublishableKey />
    </section>
  );
}
