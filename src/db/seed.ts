import { addDays, getDb, nowIso, todayIso, transaction } from "@/db";
import { hashPassword } from "@/lib/password";
import { newId } from "@/lib/ids";
import type { Role } from "@/lib/rbac";
import { createOrganization } from "@/server/orgs";
import { inviteMember } from "@/server/orgs";
import { createCustomer } from "@/server/customers";
import { adjustInvoice, cancelInvoice, createInvoice } from "@/server/invoices";
import { allocatePayment, recordPayment, refundPayment } from "@/server/payments";
import { confirmImport, uploadStatementImport } from "@/server/imports";
import { confirmReconciliation } from "@/server/reconciliation";
import { createExceptionRecord } from "@/server/exceptions";
import { dispatchOutbox } from "@/server/outbox";
import { seedShowcaseData } from "@/db/showcase";
import type { ServiceActor } from "@/lib/actor";

const PASSWORD = "ledger-demo-2026";

interface SeededUser {
  id: string;
  name: string;
  email: string;
}

async function ensureUser(db: ReturnType<typeof getDb>, email: string, name: string): Promise<SeededUser> {
  const existing = await db.prepare("SELECT id, name, email FROM users WHERE email = ?").get(email) as
    | SeededUser
    | undefined;
  if (existing) return existing;
  const id = newId("usr");
  await db.prepare(
    "INSERT INTO users (id, email, name, password_hash, created_at) VALUES (?, ?, ?, ?, ?)",
  ).run(id, email, name, hashPassword(PASSWORD), nowIso());
  return { id, name, email };
}

function actor(user: SeededUser, orgId: string, role: Role): ServiceActor {
  return { userId: user.id, userName: user.name, orgId, role };
}

export async function seedDemoData(): Promise<{ seeded: boolean; orgId?: string }> {
  return await transaction(async (db) => {
    const existingOrg = await db
      .prepare("SELECT id FROM organizations WHERE slug = ?")
      .get("northwind-studio") as { id: string } | undefined;
    if (existingOrg) {
      return { seeded: false, orgId: existingOrg.id };
    }

    const ada = await ensureUser(db, "ada@northwind.test", "Ada Okafor");
    const marcus = await ensureUser(db, "marcus@northwind.test", "Marcus Bell");
    const priya = await ensureUser(db, "priya@northwind.test", "Priya Raman");
    const tom = await ensureUser(db, "tom@northwind.test", "Tom Wallace");
    const sofia = await ensureUser(db, "sofia@harbor.test", "Sofia Marin");

    const owner = await createOrganization(
      {
        name: "Northwind Studio",
        baseCurrency: "USD",
        timezone: "America/New_York",
        invoicePrefix: "INV",
      },
      ada.id,
      ada.name,
    );
    const orgId = owner.id;
    const adaCtx = actor(ada, orgId, "owner");
    await inviteMember(adaCtx, { email: marcus.email, name: marcus.name, role: "controller" });
    await inviteMember(adaCtx, { email: priya.email, name: priya.name, role: "analyst" });
    await inviteMember(adaCtx, { email: tom.email, name: tom.name, role: "viewer" });
    const marcusCtx = actor(marcus, orgId, "controller");
    const priyaCtx = actor(priya, orgId, "analyst");

    const customerInputs = [
      { name: "Meridian Health", email: "billing@meridian-health.test", externalRef: "CUS-MER", address: "400 Harbor Ave, Boston, MA" },
      { name: "Atlas Freight", email: "ap@atlasfreight.test", externalRef: "CUS-ATL", address: "18 Dock Street, Newark, NJ" },
      { name: "Juniper Labs", email: "finance@juniperlabs.test", externalRef: "CUS-JUN", address: "77 Cedar Park, Austin, TX" },
      { name: "Kite & Co", email: "accounts@kiteco.test", externalRef: "CUS-KIT", address: "5 Market Square, Portland, OR" },
      { name: "Blue Harbor", email: "hello@blueharbor.test", externalRef: "CUS-BLU", address: "210 Bay Road, Seattle, WA" },
      { name: "Dawn Retail Group", email: "payables@dawnretail.test", externalRef: "CUS-DAW", address: "9 Union Way, Chicago, IL" },
      { name: "Cypress Media", email: "billing@cypressmedia.test", externalRef: "CUS-CYP", address: "63 Sunset Blvd, Los Angeles, CA" },
      { name: "Oakline Group", email: "finance@oakline.test", externalRef: "CUS-OAK", address: "1 Oak Court, Denver, CO" },
    ];
    const customers: Awaited<ReturnType<typeof createCustomer>>[] = [];
    for (const c of customerInputs) {
      customers.push(
        await createCustomer(adaCtx, {
          name: c.name,
          email: c.email,
          externalRef: c.externalRef,
          billingAddress: c.address,
          phone: null,
          notes: null,
        }),
      );
    }
    const byName = new Map(customers.map((c) => [c.name, c]));
    const today = todayIso();

    const mkInvoice = async (
      customerName: string,
      amount: number,
      issueOffset: number,
      dueOffset: number,
      taxRateBps = 0,
      status: "draft" | "issued" = "issued",
    ) =>
      await createInvoice(adaCtx, {
        customerId: byName.get(customerName)!.id,
        issueDate: addDays(today, issueOffset),
        dueDate: addDays(today, dueOffset),
        status,
        taxRateBps,
        lines: [
          {
            description: `${customerName} — professional services`,
            quantity: 1,
            unitPriceMinor: amount,
          },
        ],
      });

    const inv1 = await mkInvoice("Meridian Health", 125_000, -60, -30);
    const inv2 = await mkInvoice("Atlas Freight", 340_000, -45, -15);
    const inv3 = await mkInvoice("Juniper Labs", 98_000, -20, 10);
    const inv4 = await mkInvoice("Kite & Co", 210_050, -15, 15);
    const inv5 = await mkInvoice("Blue Harbor", 64_000, -75, -45);
    const inv6 = await mkInvoice("Dawn Retail Group", 189_000, -10, 20, 800);
    const inv7 = await mkInvoice("Cypress Media", 420_000, -90, -60);
    const inv8 = await mkInvoice("Oakline Group", 35_000, -3, 27, 0, "draft");
    const inv9 = await mkInvoice("Meridian Health", 76_000, -5, 25);
    const inv10 = await mkInvoice("Atlas Freight", 115_000, -35, -5);
    const inv11 = await mkInvoice("Kite & Co", 240_000, -180, -120);
    const inv12 = await mkInvoice("Juniper Labs", 130_000, -2, 28);

    const p1 = await recordPayment(marcusCtx, {
      customerId: byName.get("Meridian Health")!.id,
      amountMinor: 125_000,
      method: "bank_transfer",
      receivedAt: addDays(today, -30),
      reference: "REF-1001",
      notes: "Settled in full",
    });
    await allocatePayment(marcusCtx, { paymentId: p1.paymentId, invoiceId: inv1.id, amountMinor: 125_000 });

    const p2 = await recordPayment(marcusCtx, {
      customerId: byName.get("Atlas Freight")!.id,
      amountMinor: 140_000,
      method: "card",
      receivedAt: addDays(today, -14),
      reference: "REF-1002",
    });
    await allocatePayment(marcusCtx, { paymentId: p2.paymentId, invoiceId: inv2.id, amountMinor: 140_000 });

    const p3 = await recordPayment(marcusCtx, {
      customerId: byName.get("Kite & Co")!.id,
      amountMinor: 50_000,
      method: "check",
      receivedAt: addDays(today, -12),
      reference: "REF-1003",
    });
    await allocatePayment(marcusCtx, { paymentId: p3.paymentId, invoiceId: inv4.id, amountMinor: 50_000 });

    const p4 = await recordPayment(marcusCtx, {
      customerId: byName.get("Cypress Media")!.id,
      amountMinor: 210_000,
      method: "bank_transfer",
      receivedAt: addDays(today, -55),
      reference: "REF-1004",
    });
    await allocatePayment(marcusCtx, { paymentId: p4.paymentId, invoiceId: inv7.id, amountMinor: 210_000 });

    const p5 = await recordPayment(marcusCtx, {
      customerId: byName.get("Dawn Retail Group")!.id,
      amountMinor: 420_000,
      method: "bank_transfer",
      receivedAt: addDays(today, -8),
      reference: "REF-1005",
      notes: "Awaiting remittance advice",
    });
    await refundPayment(marcusCtx, p5.paymentId, 20_000, "Freight overcharge refunded to customer");

    const p6 = await recordPayment(marcusCtx, {
      customerId: byName.get("Kite & Co")!.id,
      amountMinor: 90_000,
      method: "bank_transfer",
      receivedAt: addDays(today, -70),
      reference: "REF-1006",
    });
    await allocatePayment(marcusCtx, { paymentId: p6.paymentId, invoiceId: inv11.id, amountMinor: 90_000 });

    const p7 = await recordPayment(marcusCtx, {
      customerId: byName.get("Atlas Freight")!.id,
      amountMinor: 15_000,
      method: "bank_transfer",
      receivedAt: addDays(today, -5),
      reference: "REF-1007",
      notes: "Unapplied credit pending instruction",
    });
    void p7;
    const p8 = await recordPayment(marcusCtx, {
      customerId: byName.get("Oakline Group")!.id,
      amountMinor: 30_000,
      method: "cash",
      receivedAt: addDays(today, -3),
      reference: "REF-1008",
    });

    const p9 = await recordPayment(marcusCtx, {
      customerId: byName.get("Atlas Freight")!.id,
      amountMinor: 100_000,
      method: "card",
      receivedAt: addDays(today, -4),
      reference: "REF-1009",
      notes: "Final settlement",
    });
    await allocatePayment(marcusCtx, { paymentId: p9.paymentId, invoiceId: inv10.id, amountMinor: 100_000 });

    await adjustInvoice(adaCtx, inv10.id, 15_000, "Service credit agreed with customer");
    await cancelInvoice(adaCtx, inv9.id, "Issued in error — replaced by INV-00012");

    const csv = [
      "Date,Description,Amount,Reference,Counterparty",
      `${addDays(today, -30)},"Wire received, invoice settlement",1250.00,REF-1001,Meridian Health`,
      `${addDays(today, -14)},"Card payout batch",1400.00,REF-1002,Atlas Freight`,
      `${addDays(today, -12)},"Check deposit",500.00,REF-1003,Kite & Co`,
      `${addDays(today, -8)},"Wire from customer",4000.00,REF-1005,Dawn Retail Group`,
      `${addDays(today, -3)},"Cash deposit",300.00,REF-1008,Oakline Group`,
      `${addDays(today, -4)},"Card settlement",1000.00,REF-1009,Atlas Freight`,
      `${addDays(today, -5)},"Transfer from Atlas",150.00,REF-1007,Atlas Freight`,
      `${addDays(today, -6)},"Transfer from unknown payer",780.00,,`,
      `${addDays(today, -9)},"Card settlement batch",2150.50,REF-2001,`,
      `${addDays(today, -2)},"ACH credit",980.00,REF-3001,Juniper Labs`,
      `${addDays(today, -1)},"Monthly account fee",-25.00,,Northwind Bank`,
      `${addDays(today, -30)},"Wire received, invoice settlement",1250.00,REF-1001,Meridian Health`,
    ].join("\n");

    const upload = await uploadStatementImport(priyaCtx, {
      filename: "northwind-operating-account.csv",
      size: Buffer.byteLength(csv),
      buffer: Buffer.from(csv, "utf8"),
    });
    const confirmed = await confirmImport(priyaCtx, upload.importId, {});
    void confirmed;

    const stx = await db
      .prepare(
        "SELECT id, external_ref, amount_minor, description, status FROM statement_transactions WHERE org_id = ?",
      )
      .all(orgId) as Array<{
      id: string;
      external_ref: string | null;
      amount_minor: number;
      description: string;
      status: string;
    }>;
    const byRef = new Map(stx.filter((s) => s.external_ref).map((s) => [s.external_ref!, s]));
    const matches: Array<[string, string, number]> = [
      ["REF-1001", p1.paymentId, 125_000],
      ["REF-1002", p2.paymentId, 140_000],
      ["REF-1003", p3.paymentId, 50_000],
      ["REF-1005", p5.paymentId, 400_000],
      ["REF-1008", p8.paymentId, 30_000],
      ["REF-1009", p9.paymentId, 100_000],
    ];
    for (const [ref, paymentId, amount] of matches) {
      const transactionRow = byRef.get(ref);
      if (!transactionRow || amount === 0) continue;
      await confirmReconciliation(adaCtx, {
        statementTransactionId: transactionRow.id,
        matches: [{ paymentId, amountMinor: amount }],
        notes: "Confirmed by operations during month-end close",
      });
    }
    const unmatchedRow = (text: string) =>
      stx.find((s) => s.description.includes(text) && s.status === "unmatched");
    const unknown = unmatchedRow("unknown payer");
    if (unknown) {
      await createExceptionRecord(db, adaCtx, {
        type: "unmatched_transaction",
        severity: "medium",
        title: "Unidentified incoming transfer of $780.00",
        description:
          "A bank transfer with no reference could not be matched to a recorded payment. Request remittance advice from the payer.",
        subjectType: "statement_transaction",
        subjectId: unknown.id,
      });
    }
    const batch = unmatchedRow("Card settlement batch");
    if (batch) {
      await createExceptionRecord(db, adaCtx, {
        type: "ambiguous_match",
        severity: "high",
        title: "Card settlement batch requires review",
        description:
          "The statement amount does not exactly match any recorded payment. Review the candidate list before allocating.",
        subjectType: "statement_transaction",
        subjectId: batch.id,
      });
    }
    const ach = unmatchedRow("ACH credit");
    if (ach) {
      await createExceptionRecord(db, adaCtx, {
        type: "underpayment",
        severity: "medium",
        title: "ACH credit of $980.00 has no payment record",
        description:
          "The customer reference suggests Juniper Labs but no payment of this amount has been recorded. Record the payment or return the credit.",
        subjectType: "statement_transaction",
        subjectId: ach.id,
      });
    }
    await createExceptionRecord(db, adaCtx, {
      type: "overpayment",
      severity: "low",
      title: "Unapplied customer funds exceed $5,000",
      description:
        "Several payments remain unapplied. Review the unallocated payments report and apply funds to open invoices or refund the customer.",
      subjectType: "report",
      subjectId: "unallocated",
    });

    // Portfolio-grade volume: more customers, invoices across every aging
    // bucket, payments, reserve-account import, reconciliations and exceptions.
    await seedShowcaseData(db, { adaCtx, marcusCtx, priyaCtx, today });

    // Second organization proves tenant isolation in demo data.
    const harbor = await createOrganization(
      { name: "Harbor Logistics", baseCurrency: "USD", timezone: "UTC", invoicePrefix: "HL" },
      sofia.id,
      sofia.name,
    );
    const sofiaCtx = actor(sofia, harbor.id, "owner");
    const portside = await createCustomer(sofiaCtx, {
      name: "Portside Foods",
      email: "ap@portside.test",
      externalRef: "HL-001",
      phone: null,
      billingAddress: "Pier 4, Oakland, CA",
      notes: null,
    });
    await createInvoice(sofiaCtx, {
      customerId: portside.id,
      issueDate: addDays(today, -10),
      dueDate: addDays(today, 20),
      lines: [
        { description: "Container handling — 4 shipments", quantity: 4, unitPriceMinor: 125_000 },
      ],
    });
    await recordPayment(sofiaCtx, {
      customerId: portside.id,
      amountMinor: 250_000,
      method: "bank_transfer",
      receivedAt: addDays(today, -4),
      reference: "HL-PAY-9001",
    });

    await dispatchOutbox(200);
    void inv3;
    void inv5;
    void inv6;
    void inv8;
    void inv12;

    return { seeded: true, orgId };
  });
}
