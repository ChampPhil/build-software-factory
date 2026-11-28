import { query } from "@/lib/db";

export const dynamic = "force-dynamic";

export async function GET(): Promise<Response> {
  try {
    const rows = await query<{ invoices: string }>("SELECT count(*)::text AS invoices FROM invoices");
    return Response.json({ ok: true, db: "up", invoices: Number(rows[0]?.invoices ?? 0) });
  } catch (err) {
    return Response.json({ ok: false, db: "down", error: (err as Error).message }, { status: 503 });
  }
}
