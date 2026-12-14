import { addDays, type Db } from "@/db";
import type { ServiceActor } from "@/lib/actor";
import { createCustomer } from "@/server/customers";
import { createInvoice } from "@/server/invoices";
import { allocatePayment, recordPayment, reversePayment } from "@/server/payments";
import { confirmImport, uploadStatementImport } from "@/server/imports";
import { confirmReconciliation } from "@/server/reconciliation";
import { createExceptionRecord, updateException, addExceptionComment } from "@/server/exceptions";

interface ShowcaseContext {
  adaCtx: ServiceActor;
  marcusCtx: ServiceActor;
  priyaCtx: ServiceActor;
  today: string;
}

/**
 * Additional volume for the demo workspace so lists paginate, aging buckets are
 * populated, and the reconciliation/exception queues look like a live month-end.
 * Everything goes through the normal domain services and stays inside the
 * seed transaction, so invariants, journals, audit and outbox remain intact.
 */
export async function seedShowcaseData(db: Db, ctx: ShowcaseContext): Promise<void> {
  const { adaCtx, marcusCtx, priyaCtx, today } = ctx;

  const customerInputs = [
    { name: "Northstar Clinics", email: "ap@northstarclinics.test", ref: "CUS-NOR", address: "1200 Market St, Philadelphia, PA" },
    { name: "Cedar & Finch", email: "finance@cedarfinch.test", ref: "CUS-CED", address: "44 Alder Lane, Portland, OR" },
    { name: "Lumen Architecture", email: "accounts@lumenarch.test", ref: "CUS-LUM", address: "18 Foundry Row, Chicago, IL" },
    { name: "Tidewater Supply", email: "payables@tidewatersupply.test", ref: "CUS-TID", address: "9 Wharf Road, Norfolk, VA" },
    { name: "Redwood Legal", email: "billing@redwoodlegal.test", ref: "CUS-RED", address: "300 Grove Street, San Francisco, CA" },
    { name: "Brightline Labs", email: "finance@brightlinelabs.test", ref: "CUS-BRI", address: "77 Innovation Way, Boston, MA" },
    { name: "Summit Manufacturing", email: "ap@summitmfg.test", ref: "CUS-SUM", address: "5200 Industrial Blvd, Cleveland, OH" },
    { name: "Fairview Schools", email: "businessoffice@fairviewschools.test", ref: "CUS-FAI", address: "12 Campus Drive, Madison, WI" },
    { name: "Granite Works", email: "accounts@graniteworks.test", ref: "CUS-GRA", address: "85 Quarry Road, Concord, NH" },
    { name: "Orchard Foods", email: "payables@orchardfoods.test", ref: "CUS-ORC", address: "210 Harvest Lane, Fresno, CA" },
    { name: "Beacon Energy", email: "finance@beaconenergy.test", ref: "CUS-BEA", address: "900 Turbine Way, Houston, TX" },
    { name: "Pioneer Logistics", email: "ap@pioneerlogistics.test", ref: "CUS-PIO", address: "45 Freight Terminal, Memphis, TN" },
    { name: "Harborview Dental", email: "billing@harborviewdental.test", ref: "CUS-HAR", address: "60 Bayfront Plaza, Tampa, FL" },
    { name: "Willow Creek", email: "hello@willowcreek.test", ref: "CUS-WIL", address: "8 Meadow Court, Boise, ID" },
    { name: "Aurora Robotics", email: "finance@aurorarobotics.test", ref: "CUS-AUR", address: "1400 Circuit Ave, Austin, TX" },
    { name: "Sable & Stone", email: "accounts@sablestone.test", ref: "CUS-SAB", address: "23 Mason Street, Providence, RI" },
  ];

  const customers = new Map<string, Awaited<ReturnType<typeof createCustomer>>>();
  for (const c of customerInputs) {
    const created = await createCustomer(adaCtx, {
      name: c.name,
      email: c.email,
      externalRef: c.ref,
      billingAddress: c.address,
      phone: null,
      notes: null,
    });
    customers.set(c.name, created);
  }

  type ShowcaseInvoiceInput = {
    key: string;
    customer: string;
    description: string;
    amount: number;
    issueOffset: number;
    dueOffset: number;
    taxRateBps?: number;
    status?: "draft" | "issued";
  };

  const invoiceInputs: ShowcaseInvoiceInput[] = [
    { key: "northstar-paid", customer: "Northstar Clinics", description: "Quarterly care coordination retainer", amount: 145_000, issueOffset: -25, dueOffset: 5 },
    { key: "cedar-paid", customer: "Cedar & Finch", description: "Brand identity sprint", amount: 78_000, issueOffset: -45, dueOffset: -15 },
    { key: "lumen-partial", customer: "Lumen Architecture", description: "Design system audit", amount: 210_000, issueOffset: -33, dueOffset: -3 },
    { key: "tidewater-partial", customer: "Tidewater Supply", description: "Warehouse shelving installation", amount: 165_000, issueOffset: -62, dueOffset: -32 },
    { key: "redwood-partial", customer: "Redwood Legal", description: "Contract remediation programme", amount: 318_000, issueOffset: -18, dueOffset: 12 },
    { key: "brightline-paid", customer: "Brightline Labs", description: "Lab automation discovery", amount: 76_500, issueOffset: -55, dueOffset: -5 },
    { key: "summit-partial", customer: "Summit Manufacturing", description: "Production line telemetry", amount: 208_000, issueOffset: -70, dueOffset: -10, taxRateBps: 600 },
    { key: "fairview-paid", customer: "Fairview Schools", description: "Enrolment portal retainer", amount: 154_000, issueOffset: -80, dueOffset: -20 },
    { key: "granite-open", customer: "Granite Works", description: "ERP data migration", amount: 445_000, issueOffset: -95, dueOffset: -35 },
    { key: "orchard-partial", customer: "Orchard Foods", description: "Cold-chain compliance review", amount: 112_500, issueOffset: -115, dueOffset: -55 },
    { key: "beacon-partial", customer: "Beacon Energy", description: "Grid analytics pilot", amount: 268_000, issueOffset: -125, dueOffset: -65, taxRateBps: 800 },
    { key: "harborview-open", customer: "Harborview Dental", description: "Patient intake workflow", amount: 84_500, issueOffset: -150, dueOffset: -90 },
    { key: "pioneer-open", customer: "Pioneer Logistics", description: "Fleet integration phase 2", amount: 199_900, issueOffset: -180, dueOffset: -120 },
    { key: "willow-open", customer: "Willow Creek", description: "Website accessibility audit", amount: 63_000, issueOffset: -200, dueOffset: -140 },
    { key: "aurora-draft", customer: "Aurora Robotics", description: "Fleet safety dashboard", amount: 92_000, issueOffset: -10, dueOffset: 30, status: "draft" },
    { key: "sable-draft", customer: "Sable & Stone", description: "Partner portal workshop", amount: 287_500, issueOffset: -7, dueOffset: 23, status: "draft" },
  ];

  const invoices = new Map<string, { id: string; customerId: string }>();
  for (const inv of invoiceInputs) {
    const customer = customers.get(inv.customer);
    if (!customer) throw new Error(`Missing showcase customer ${inv.customer}`);
    const created = await createInvoice(adaCtx, {
      customerId: customer.id,
      issueDate: addDays(today, inv.issueOffset),
      dueDate: addDays(today, inv.dueOffset),
      status: inv.status ?? "issued",
      taxRateBps: inv.taxRateBps ?? 0,
      notes: `Showcase invoice — ${inv.description}`,
      lines: [{ description: inv.description, quantity: 1, unitPriceMinor: inv.amount }],
    });
    invoices.set(inv.key, { id: created.id, customerId: customer.id });
  }

  interface ShowcasePayment {
    ref: string;
    customer: string;
    amount: number;
    method: "bank_transfer" | "card" | "check" | "cash" | "direct_debit";
    dayOffset: number;
    notes?: string;
    allocation?: { invoiceKey: string; amount: number };
  }

  const paymentInputs: ShowcasePayment[] = [
    { ref: "REF-2001", customer: "Northstar Clinics", amount: 145_000, method: "bank_transfer", dayOffset: -25, notes: "Settled in full", allocation: { invoiceKey: "northstar-paid", amount: 145_000 } },
    { ref: "REF-2002", customer: "Cedar & Finch", amount: 78_000, method: "card", dayOffset: -45, allocation: { invoiceKey: "cedar-paid", amount: 78_000 } },
    { ref: "REF-2003", customer: "Lumen Architecture", amount: 210_000, method: "bank_transfer", dayOffset: -30, notes: "Part remitted; design milestone pending", allocation: { invoiceKey: "lumen-partial", amount: 120_000 } },
    { ref: "REF-2004", customer: "Tidewater Supply", amount: 165_000, method: "check", dayOffset: -60, allocation: { invoiceKey: "tidewater-partial", amount: 100_000 } },
    { ref: "REF-2005", customer: "Redwood Legal", amount: 150_000, method: "card", dayOffset: -18, allocation: { invoiceKey: "redwood-partial", amount: 150_000 } },
    { ref: "REF-2006", customer: "Brightline Labs", amount: 76_500, method: "bank_transfer", dayOffset: -5, allocation: { invoiceKey: "brightline-paid", amount: 76_500 } },
    { ref: "REF-2007", customer: "Summit Manufacturing", amount: 100_000, method: "bank_transfer", dayOffset: -8, allocation: { invoiceKey: "summit-partial", amount: 100_000 } },
    { ref: "REF-2008", customer: "Fairview Schools", amount: 154_000, method: "direct_debit", dayOffset: -15, allocation: { invoiceKey: "fairview-paid", amount: 154_000 } },
    { ref: "REF-2009", customer: "Orchard Foods", amount: 50_000, method: "check", dayOffset: -10, allocation: { invoiceKey: "orchard-partial", amount: 50_000 } },
    { ref: "REF-2010", customer: "Beacon Energy", amount: 100_000, method: "card", dayOffset: -12, allocation: { invoiceKey: "beacon-partial", amount: 100_000 } },
    { ref: "REF-2011", customer: "Harborview Dental", amount: 84_500, method: "cash", dayOffset: -4, notes: "Unapplied — awaiting invoice" },
    { ref: "REF-2012", customer: "Pioneer Logistics", amount: 75_000, method: "bank_transfer", dayOffset: -6, notes: "Unapplied customer credit" },
    { ref: "REF-2013", customer: "Northstar Clinics", amount: 22_000, method: "bank_transfer", dayOffset: -1 },
    { ref: "REF-2014", customer: "Cedar & Finch", amount: 18_000, method: "card", dayOffset: -2 },
    { ref: "REF-2015", customer: "Lumen Architecture", amount: 40_000, method: "check", dayOffset: -3 },
    { ref: "REF-2016", customer: "Tidewater Supply", amount: 12_500, method: "cash", dayOffset: -1 },
  ];

  const paymentsByRef = new Map<string, string>();
  for (const p of paymentInputs) {
    const customer = customers.get(p.customer);
    if (!customer) throw new Error(`Missing showcase customer ${p.customer}`);
    const payment = await recordPayment(marcusCtx, {
      customerId: customer.id,
      amountMinor: p.amount,
      method: p.method,
      receivedAt: addDays(today, p.dayOffset),
      reference: p.ref,
      notes: p.notes ?? null,
    });
    paymentsByRef.set(p.ref, payment.paymentId);
    if (p.allocation) {
      const invoice = invoices.get(p.allocation.invoiceKey);
      if (!invoice) throw new Error(`Missing showcase invoice ${p.allocation.invoiceKey}`);
      await allocatePayment(marcusCtx, {
        paymentId: payment.paymentId,
        invoiceId: invoice.id,
        amountMinor: p.allocation.amount,
      });
    }
  }

  // A deliberately reversed duplicate receipt gives the audit trail a reversal story.
  const brightline = customers.get("Brightline Labs");
  if (!brightline) throw new Error("Missing showcase customer Brightline Labs");
  const duplicateReceipt = await recordPayment(marcusCtx, {
    customerId: brightline.id,
    amountMinor: 315_000,
    method: "bank_transfer",
    receivedAt: addDays(today, -9),
    reference: "REF-2017",
    notes: "Duplicate receipt of Brightline invoice",
  });
  await reversePayment(
    marcusCtx,
    duplicateReceipt.paymentId,
    "Duplicate bank credit identified during reconciliation; reversed with compensating journal.",
  );

  const statementRows = [
    "Date,Description,Amount,Reference,Counterparty",
    `${addDays(today, -25)},"Reserve settlement — Northstar Clinic",1450.00,REF-2001,Northstar Clinics`,
    `${addDays(today, -45)},"Card settlement — Cedar & Finch",780.00,REF-2002,Cedar & Finch`,
    `${addDays(today, -30)},"Wire — Lumen Architecture",2100.00,REF-2003,Lumen Architecture`,
    `${addDays(today, -5)},"Wire — Brightline Labs",765.00,REF-2006,Brightline Labs`,
    `${addDays(today, -15)},"Direct debit — Fairview Schools",1540.00,REF-2008,Fairview Schools`,
    `${addDays(today, -2)},"Transfer from Northstar Clinic",220.00,REF-2013,Northstar Clinics`,
    `${addDays(today, -3)},"Check deposit — Lumen",400.00,REF-2015,Lumen Architecture`,
    `${addDays(today, -1)},"Cash deposit — Tidewater",125.00,REF-2016,Tidewater Supply`,
    `${addDays(today, -6)},"Wire from Pioneer Logistics",750.00,REF-2012,Pioneer Logistics`,
    `${addDays(today, -2)},"Card settlement — Cedar & Finch",180.00,REF-2014,Cedar & Finch`,
    `${addDays(today, -4)},"Cash deposit — Harborview",845.00,REF-2011,Harborview Dental`,
    `${addDays(today, -7)},"Reserve transfer — source verification",1875.00,RES-3001,`,
    `${addDays(today, -11)},"Reserve account transfer",640.00,RES-3002,`,
    `${addDays(today, -13)},"Reserve account transfer",312.50,RES-3003,`,
    `${addDays(today, -16)},"Reserve account transfer",1290.00,RES-3004,`,
    `${addDays(today, -19)},"Reserve account transfer",455.00,RES-3005,`,
    `${addDays(today, -22)},"Reserve account transfer",980.00,RES-3006,`,
    `${addDays(today, -28)},"Reserve account transfer",2050.00,RES-3007,`,
    `${addDays(today, -9)},"Monthly account fee",-18.50,,Northwind Bank`,
    `${addDays(today, -25)},"Reserve settlement — Northstar Clinic",1450.00,REF-2001,Northstar Clinics`,
  ].join("\n");

  const secondImport = await uploadStatementImport(priyaCtx, {
    filename: "northwind-reserve-account.csv",
    size: Buffer.byteLength(statementRows),
    buffer: Buffer.from(statementRows, "utf8"),
  });
  const secondConfirmed = await confirmImport(priyaCtx, secondImport.importId, {});
  void secondConfirmed;

  const newTransactions = await db
    .prepare(
      `SELECT id, external_ref, description, status
       FROM statement_transactions
       WHERE org_id = ? AND import_id = ?`,
    )
    .all<{ id: string; external_ref: string | null; description: string; status: string }>(
      adaCtx.orgId,
      secondImport.importId,
    );
  const txnByRef = new Map(
    newTransactions.filter((t) => t.external_ref).map((t) => [t.external_ref!, t]),
  );

  const matches: Array<[string, number]> = [
    ["REF-2001", 145_000],
    ["REF-2002", 78_000],
    ["REF-2003", 210_000],
    ["REF-2006", 76_500],
    ["REF-2008", 154_000],
  ];
  for (const [ref, amount] of matches) {
    const txn = txnByRef.get(ref);
    const paymentId = paymentsByRef.get(ref);
    if (!txn || !paymentId) continue;
    await confirmReconciliation(adaCtx, {
      statementTransactionId: txn.id,
      matches: [{ paymentId, amountMinor: amount }],
      notes: "Reserve-account month-end matching",
    });
  }

  const suspiciousTxn = txnByRef.get("RES-3001");
  if (suspiciousTxn) {
    const exId = await createExceptionRecord(db, marcusCtx, {
      type: "suspicious_activity",
      severity: "critical",
      title: "Large reserve-account transfer requires source verification",
      description:
        "An incoming transfer of $1,875.00 arrived from an unknown originator with no remittance advice. Verify the source before recording a payment.",
      subjectType: "statement_transaction",
      subjectId: suspiciousTxn.id,
      assigneeUserId: marcusCtx.userId,
    });
    await addExceptionComment(
      marcusCtx,
      exId,
      "Bank trace requested; treasury is confirming whether this belongs to a customer remittance.",
    );
    await updateException(marcusCtx, exId, { status: "in_review" });
  }

  const duplicateRow = await db
    .prepare("SELECT id FROM import_rows WHERE import_id = ? AND status = 'duplicate' LIMIT 1")
    .get<{ id: string }>(secondImport.importId);
  if (duplicateRow) {
    const dupId = await createExceptionRecord(db, priyaCtx, {
      type: "duplicate_candidate",
      severity: "medium",
      title: "Possible duplicate reserve-account line",
      description:
        "The reserve account file repeats the Northstar Clinic REF-2001 line. The duplicate was excluded from the import and needs review.",
      subjectType: "import_row",
      subjectId: duplicateRow.id,
      assigneeUserId: priyaCtx.userId,
    });
    await addExceptionComment(priyaCtx, dupId, "Matched against the operating-account import; excluding from reconciliation queue.");
  }

  const importExceptionId = await createExceptionRecord(db, priyaCtx, {
    type: "import_validation",
    severity: "low",
    title: "Reserve import completed with one duplicate row",
    description:
      "The reserve-account CSV contained 19 valid rows and one duplicate fingerprint. Valid rows are ready for reconciliation.",
    subjectType: "statement_import",
    subjectId: secondImport.importId,
    assigneeUserId: priyaCtx.userId,
  });
  await updateException(priyaCtx, importExceptionId, {
    status: "dismissed",
    resolutionNote: "Duplicate row excluded automatically; no further action required.",
  });

  const reversalExceptionId = await createExceptionRecord(db, marcusCtx, {
    type: "reversal",
    severity: "medium",
    title: "Duplicate receipt reversed after bank check",
    description:
      "REF-2017 was recorded twice for Brightline Labs. The duplicate receipt was reversed with a compensating journal; no customer credit remains.",
    subjectType: "payment",
    subjectId: duplicateReceipt.paymentId,
    assigneeUserId: marcusCtx.userId,
  });
  await addExceptionComment(marcusCtx, reversalExceptionId, "Bank confirmed a single credit; reversal posted and customer notified.");
  await updateException(marcusCtx, reversalExceptionId, {
    status: "resolved",
    resolutionNote: "Duplicate receipt reversed; books and bank statement agree.",
  });
}
