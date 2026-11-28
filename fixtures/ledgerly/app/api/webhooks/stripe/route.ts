import { recordPayment } from "@/lib/invoice-repo";
import { stripe } from "@/lib/stripe";

export const dynamic = "force-dynamic";

/** Stripe calls this when a checkout completes. The signature is checked before anything is written. */
export async function POST(request: Request): Promise<Response> {
  const secret = process.env.STRIPE_WEBHOOK_SECRET;
  const signature = request.headers.get("stripe-signature");
  if (!secret || !signature) return new Response("missing signature", { status: 400 });
  let event;
  try {
    event = stripe().webhooks.constructEvent(await request.text(), signature, secret);
  } catch {
    return new Response("bad signature", { status: 400 });
  }
  if (event.type === "checkout.session.completed") {
    const session = event.data.object;
    if (session.client_reference_id && session.amount_total !== null) {
      await recordPayment(Number(session.client_reference_id), session.id, session.amount_total);
    }
  }
  return Response.json({ received: true });
}
