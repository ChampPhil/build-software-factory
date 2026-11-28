import { appName } from "@/lib/brand";

export default function Home() {
  return (
    <section>
      <h1>{appName()}: invoices that get paid</h1>
      <p>Send invoices, take card payments through Stripe, and see what is still owed at a glance.</p>
      <p>
        <a href="/login">Sign in</a>
      </p>
    </section>
  );
}
