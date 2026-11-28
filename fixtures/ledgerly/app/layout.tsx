import type { Metadata } from "next";
import type { ReactNode } from "react";
import { appName } from "@/lib/brand";

export const metadata: Metadata = {
  title: appName(),
  description: "Invoices and payments for small studios",
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en">
      <body style={{ fontFamily: "system-ui, sans-serif", margin: 0, color: "#111" }}>
        <header style={{ display: "flex", gap: 16, alignItems: "center", padding: "12px 24px", borderBottom: "1px solid #ddd" }}>
          <a href="/" style={{ fontWeight: 700, textDecoration: "none", color: "inherit" }}>{appName()}</a>
          <nav style={{ display: "flex", gap: 12 }}>
            <a href="/dashboard">Dashboard</a>
            <a href="/invoices">Invoices</a>
            <a href="/settings/billing">Billing</a>
          </nav>
        </header>
        <main style={{ padding: 24, maxWidth: 960 }}>{children}</main>
      </body>
    </html>
  );
}
