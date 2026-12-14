import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { getPageActor } from "@/server/auth";
import { LoginForm } from "@/components/LoginForm";

export const metadata: Metadata = { title: "Sign in" };

export default async function LoginPage() {
  const actor = await getPageActor();
  if (actor) redirect("/");

  return (
    <div className="login-page">
      <section className="login-side" aria-label="About Ledger">
        <div>
          <Link href="/login" className="brand">
            <span className="brand-mark" aria-hidden="true">L</span>
            <span>
              <span className="brand-name">Ledger</span>
              <span className="brand-sub">Financial operations</span>
            </span>
          </Link>
          <h2 className="login-headline">Every payment accounted for.</h2>
          <p className="login-lede">
            Ledger is a reconciliation-first operations platform for teams still closing the month in
            spreadsheets. Import the bank statement, match it against recorded payments, and know
            exactly what remains unresolved.
          </p>
          <div className="login-points">
            <div className="login-point">
              <span className="tick" aria-hidden="true">01</span>
              <span>Double-entry books with immutable posted journals and explicit reversals.</span>
            </div>
            <div className="login-point">
              <span className="tick" aria-hidden="true">02</span>
              <span>Explainable match scores — amounts, references, dates and customer evidence.</span>
            </div>
            <div className="login-point">
              <span className="tick" aria-hidden="true">03</span>
              <span>Organization-level isolation, role-based access and a tamper-evident audit chain.</span>
            </div>
          </div>
        </div>
        <div className="login-foot">Ledger 1.0 · Demonstration environment</div>
      </section>
      <main className="login-main">
        <LoginForm showDemoCredentialHint={process.env.NODE_ENV !== "production"} />
      </main>
    </div>
  );
}
