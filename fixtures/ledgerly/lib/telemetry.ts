/**
 * Whether error reporting is switched on for this deployment.
 *
 * Reporting is optional: the app runs the same without a Sentry project, it
 * just does not send errors anywhere. Nothing is sent from this file.
 *
 * Returns true when SENTRY_DSN is set to an https address.
 */
export function telemetryEnabled(): boolean {
  const dsn = process.env.SENTRY_DSN;
  return typeof dsn === "string" && dsn.startsWith("https://");
}
