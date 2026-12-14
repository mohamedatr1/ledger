import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { getPageActor } from "@/server/auth";
import { customerOptions } from "@/server/customers";
import { can } from "@/lib/rbac";
import { NewPaymentForm } from "@/components/NewPaymentForm";
import { PageHeader } from "@/components/ui";
import { one, type SearchParams } from "@/lib/params";

export const metadata: Metadata = { title: "Record payment" };

export default async function NewPaymentPage({ searchParams }: { searchParams: Promise<SearchParams> }) {
  const actor = await getPageActor();
  if (!actor) redirect("/login");
  if (!can(actor.role, "payments:write")) {
    return <div className="page"><PageHeader title="Record payment" /><div className="alert alert-error">Your role cannot record payments.</div></div>;
  }
  const sp = await searchParams;
  const customers = await customerOptions(actor);
  return (
    <div className="page">
      <PageHeader
        eyebrow="Cash operations"
        title="Record payment"
        description="Payments are recorded gross. Applying them to invoices is a separate allocation that can be reversed without editing history."
        actions={<Link className="btn btn-ghost" href="/payments">Cancel</Link>}
      />
      <NewPaymentForm
        customers={customers}
        currency={actor.baseCurrency}
        today={new Date().toISOString().slice(0, 10)}
        defaultCustomerId={one(sp.customerId)}
      />
    </div>
  );
}
