import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { closeDb } from "@/db";
import { AppError } from "@/lib/errors";
import { cancelImport, confirmImport, getImport, remapImport, uploadStatementImport, listImports } from "@/server/imports";
import { bootstrap, createTestCustomer, type Bootstrap } from "./helpers";

let ctx: Bootstrap;

beforeEach(async () => {
  ctx = await bootstrap("owner");
});
afterAll(async () => await closeDb());

function csv(rows: string[]): string {
  return ["Date,Description,Amount,Reference,Counterparty", ...rows].join("\n");
}

async function upload(text: string, name = "statement.csv") {
  return await uploadStatementImport(ctx.actor, {
    filename: name,
    size: Buffer.byteLength(text),
    buffer: Buffer.from(text, "utf8"),
  });
}

async function statementRows() {
  return await ctx.db
    .prepare("SELECT * FROM statement_transactions WHERE org_id = ? ORDER BY txn_date, row_number")
    .all(ctx.organization.id) as Array<{
    id: string;
    txn_date: string;
    description: string;
    amount_minor: number;
    external_ref: string | null;
    status: string;
    fingerprint: string;
    import_id: string;
  }>;
}

describe("bank statement import pipeline", () => {
  it("parses, previews and confirms a statement without creating duplicates", async () => {
    await createTestCustomer(ctx.actor);
    const text = csv([
      "2026-03-01,\"Wire received, invoice 1001\",1250.00,REF-1001,Meridian Health",
      "2026-03-02,Card payout,\"1,400.50\",REF-1002,Atlas Freight",
      "2026-03-03,Monthly fee,-25.00,,Northwind Bank",
    ]);
    const uploaded = await upload(text);
    expect(uploaded.needsMapping).toBe(false);
    expect(uploaded.rowCount).toBe(3);

    const preview = await getImport(ctx.actor, uploaded.importId);
    expect(preview.import.status).toBe("preview_ready");
    expect(preview.import.valid_count).toBe(3);
    expect(preview.import.invalid_count).toBe(0);
    expect(preview.rows.map((r) => r.status)).toEqual(["valid", "valid", "valid"]);

    const result = await confirmImport(ctx.actor, uploaded.importId, {});
    expect(result.imported).toBe(3);
    expect(await statementRows()).toHaveLength(3);
    expect((await statementRows())[0].external_ref).toBe("REF-1001");
    expect((await statementRows())[1].amount_minor).toBe(140_050);
    expect((await statementRows())[2].amount_minor).toBe(-2500);

    const after = await getImport(ctx.actor, uploaded.importId);
    expect(after.import.status).toBe("confirmed");
    await expect(confirmImport(ctx.actor, uploaded.importId, {})).rejects.toThrow(/already confirmed/i);

    await expect(upload(text, "same-file.csv")).rejects.toThrow(/already uploaded|checksum/i);
    expect(await statementRows()).toHaveLength(3);

    const attempts = await ctx.db.prepare("SELECT COUNT(*) AS c FROM statement_transactions").get() as { c: number };
    expect(attempts.c).toBe(3);
  });

  it("allows a cancelled upload of the same bytes to be retried safely", async () => {
    const text = csv(["2026-03-01,Retry deposit,100.00,REF-RETRY,Customer A"]);
    const first = await upload(text, "retry.csv");
    await cancelImport(ctx.actor, first.importId);
    expect((await getImport(ctx.actor, first.importId)).import.status).toBe("cancelled");

    const retried = await upload(text, "retry.csv");
    expect(retried.importId).toBe(first.importId);
    expect((await getImport(ctx.actor, retried.importId)).import.status).toBe("preview_ready");
    const result = await confirmImport(ctx.actor, retried.importId, {});
    expect(result.imported).toBe(1);
    expect(await statementRows()).toHaveLength(1);
  });

  it("flags overlapping rows as duplicates instead of importing them again", async () => {
    await upload(csv(["2026-03-01,Deposit,100.00,REF-D1,Customer A"]));
    const first = await ctx.db
      .prepare("SELECT id FROM statement_imports WHERE org_id = ?")
      .get(ctx.organization.id) as { id: string };
    await confirmImport(ctx.actor, first.id, {});

    const text = csv([
      "2026-03-01,Deposit,100.00,REF-D1,Customer A",
      "2026-03-04,New deposit,75.00,REF-D2,Customer B",
    ]);
    const second = await upload(text, "overlap.csv");
    const preview = await getImport(ctx.actor, second.importId);
    expect(preview.import.duplicate_count).toBe(1);
    expect(preview.import.valid_count).toBe(1);

    const result = await confirmImport(ctx.actor, second.importId, {});
    expect(result.imported).toBe(1);
    expect(result.duplicates).toBe(1);
    expect(result.exceptionIds.length).toBeGreaterThan(0);
    expect(await statementRows()).toHaveLength(2);
  });

  it("blocks confirmation while invalid rows remain unless explicitly skipped", async () => {
    const text = csv([
      "2026-03-01,Good row,10.00,REF-OK,Customer A",
      "not-a-date,Bad date,20.00,REF-BAD,Customer B",
      "2026-03-02,Bad amount,abc,REF-BAD2,Customer C",
    ]);
    const uploaded = await upload(text, "invalid.csv");
    const preview = await getImport(ctx.actor, uploaded.importId);
    expect(preview.import.invalid_count).toBe(2);
    expect(preview.import.valid_count).toBe(1);

    let error: unknown;
    try {
      await confirmImport(ctx.actor, uploaded.importId, {});
    } catch (err) {
      error = err;
    }
    expect(error).toBeInstanceOf(AppError);
    expect((error as AppError).status).toBe(422);
    expect((error as AppError).details).toMatchObject({ invalidCount: 2 });
    expect(await statementRows()).toHaveLength(0);
    expect((await getImport(ctx.actor, uploaded.importId)).import.status).toBe("preview_ready");

    const result = await confirmImport(ctx.actor, uploaded.importId, { skipInvalid: true });
    expect(result.imported).toBe(1);
    expect(result.skippedInvalid).toBe(2);
    expect(result.exceptionIds.length).toBeGreaterThan(0);
    expect(await statementRows()).toHaveLength(1);
  });

  it("supports remapping a headerless file", async () => {
    const text = ["2026-04-01,Deposit from customer,250.00,REF-X,Customer Z"].join("\n");
    const uploaded = await upload(text, "headerless.csv");
    expect(uploaded.needsMapping).toBe(true);
    expect((await getImport(ctx.actor, uploaded.importId)).import.status).toBe("uploaded");

    const mapped = await remapImport(ctx.actor, uploaded.importId, {
      hasHeader: false,
      date: 0,
      description: 1,
      amount: 2,
      debit: -1,
      credit: -1,
      reference: 3,
      counterparty: 4,
      currency: -1,
      dateFormat: "auto",
    });
    expect(mapped.valid).toBe(1);
    const preview = await getImport(ctx.actor, uploaded.importId);
    expect(preview.import.status).toBe("preview_ready");
    await confirmImport(ctx.actor, uploaded.importId, {});
    expect((await statementRows())[0].amount_minor).toBe(25_000);
    expect((await statementRows())[0].external_ref).toBe("REF-X");
  });

  it("rejects unsupported currencies and binary files", async () => {
    const currencyText = csv(["2026-03-01,Foreign,10.00,REF-C,Customer"]).replace(
      "Date,Description,Amount,Reference,Counterparty",
      "Date,Description,Amount,Reference,Counterparty,Currency",
    ).replace("Customer", "Customer,EUR");
    const uploaded = await upload(currencyText, "eur.csv");
    const preview = await getImport(ctx.actor, uploaded.importId);
    expect(preview.import.invalid_count).toBe(1);
    expect(preview.rows[0].errors.join(" ")).toMatch(/currency/i);

    await expect(
      uploadStatementImport(ctx.actor, {
        filename: "binary.csv",
        size: 4,
        buffer: Buffer.from([0, 1, 2, 3]),
      }),
    ).rejects.toThrow(/binary/i);
  });

  it("lists imports for the active organization only", async () => {
    await upload(csv(["2026-03-01,Deposit,100.00,REF-1,Customer A"]));
    const list = await listImports(ctx.actor, { page: 1, pageSize: 10 });
    expect(list.total).toBe(1);
    const other = await bootstrap("owner");
    void other;
    expect((await listImports(other.actor, { page: 1, pageSize: 10 })).total).toBe(0);
  });
});
