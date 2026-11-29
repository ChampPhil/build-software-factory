/** The product name. Set per deployment so white-label builds can rename it. */
export function appName(): string {
  return process.env.NEXT_PUBLIC_APP_NAME || "Ledgerly";
}
