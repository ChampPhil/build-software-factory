"use client";

import { stripeMode } from "@/lib/stripe-mode";

export function PublishableKey() {
  const mode = stripeMode(process.env.NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY);
  return (
    <p data-testid="stripe-mode">
      {mode === "missing" ? "Stripe is not connected." : `Stripe is connected in ${mode} mode.`}
    </p>
  );
}
