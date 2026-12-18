/**
 * What to tell a person when the coding tool signs in with a plan (a subscription or a Copilot plan) instead of an API key.
 * A plan is not billed by the request, so there is no dollar amount the factory could stop a run at.
 * Used by the runner's `bsf connect` and by the dashboard, so both say the same thing.
 */
export const NO_DOLLAR_CAP_NOTICE =
  "This tool signs in with a subscription, so the factory can't stop it at a dollar amount. Each run is stopped by its time limit, and your plan's own limits apply.";

/** True when runs on this plan cannot be stopped at a dollar amount. `billingMode` is "api", "api_key", "subscription" or "credits". */
export function hasNoDollarCap(billingMode: string | null | undefined): boolean {
  return billingMode === "subscription" || billingMode === "credits";
}
