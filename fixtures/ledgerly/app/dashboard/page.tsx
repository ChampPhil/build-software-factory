import { requireUser } from "@/lib/auth";
import { listInvoices } from "@/lib/invoice-repo";
import { isOverdue, outstandingCents } from "@/lib/invoices";
import { formatMoney } from "@/lib/money";
import { SignOutButton } from "@/components/SignOutButton";

export const dynamic = "force-dynamic";

export default async function Dashboard() {
  const user = await requireUser();
  const invoices = await listInvoices(user.orgId);
  const today = new Date().toISOString().slice(0, 10);
  const overdue = invoices.filter((inv) => isOverdue(inv, today));
  return (
    <section>
      <h1>{`Welcome back, ${user.name}`}</h1>
      <dl>
        <dt>Outstanding</dt>
        <dd data-testid="outstanding">{formatMoney(outstandingCents(invoices))}</dd>
        <dt>Overdue invoices</dt>
        <dd data-testid="overdue">{overdue.length}</dd>
        <dt>Drafts</dt>
        <dd>{invoices.filter((inv) => inv.status === "draft").length}</dd>
      </dl>
      <p>
        <a href="/invoices">See all invoices</a>
      </p>
      <SignOutButton />
    </section>
  );
}
