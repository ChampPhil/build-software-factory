import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { listInvoices } from "@/lib/invoice-repo";
import { toCsv } from "@/lib/invoices";

export const dynamic = "force-dynamic";

export async function GET(): Promise<Response> {
  const session = await getServerSession(authOptions);
  if (!session?.user?.orgId) return new Response("sign in first", { status: 401 });
  const csv = toCsv(await listInvoices(session.user.orgId));
  const day = new Date().toISOString().slice(0, 10);
  return new Response(csv, {
    headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": `attachment; filename="invoices-${day}.csv"`,
    },
  });
}
