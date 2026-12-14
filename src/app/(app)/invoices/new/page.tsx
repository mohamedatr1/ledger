import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { getPageActor } from "@/server/auth";
import { customerOptions } from "@/server/customers";
import { can } from "@/lib/rbac";
import { InvoiceForm } from "@/components/InvoiceForm";
import { PageHeader } from "@/components/ui";
import { one, type SearchParams } from "@/lib/params";

export const metadata: Metadata = { title: "New invoice" };

export default async function NewInvoicePage({ searchParams }: { searchParams: Promise<SearchParams> }) {
  const actor = await getPageActor();
  if (!actor) redirect("/login");
  if (!can(actor.role, "invoices:write")) {
    return <div className="page"><PageHeader title="New invoice" /><div className="alert alert-error">Your role cannot create invoices.</div></div>;
  }
  const sp = await searchParams;
  const customers = await customerOptions(actor);
  const today = new Date().toISOString().slice(0, 10);
  if (customers.length === 0) {
    return (
      <div className="page narrow">
        <PageHeader title="New invoice" />
        <div className="alert alert-info">
          Add a customer before issuing an invoice. <Link href="/customers/new">Create customer</Link>
        </div>
      </div>
    );
  }
  return (
    <div className="page">
      <PageHeader
        eyebrow="Receivables"
        title="New invoice"
        description={`All amounts are in ${actor.baseCurrency}, the organization's functional currency. Issuing posts receivable, revenue and tax in one atomic transaction.`}
        actions={<Link className="btn btn-ghost" href="/invoices">Cancel</Link>}
      />
      <InvoiceForm
        customers={customers}
        currency={actor.baseCurrency}
        today={today}
        defaultCustomerId={one(sp.customerId)}
      />
    </div>
  );
}
