/**
 * Which Stripe mode a publishable key belongs to.
 *
 * key: the publishable key, or undefined when it was not set at build time.
 */
export function stripeMode(key: string | undefined): "test" | "live" | "missing" {
  if (!key) return "missing";
  if (key.startsWith("pk_live_")) return "live";
  return "test";
}
