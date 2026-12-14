import { NextResponse } from "next/server";
import { listImports, uploadStatementImport } from "@/server/imports";
import { clientIp, pageMeta, rateLimit, readJson, readPage, withAuth } from "@/server/http";
import { importMappingSchema } from "@/server/schemas";
import { validation } from "@/lib/errors";

export const GET = withAuth({ capability: "imports:read" }, async ({ req, actor }) => {
  const search = new URL(req.url).searchParams;
  const page = readPage(search);
  const result = await listImports(actor, {
    status: search.get("status") ?? undefined,
    q: search.get("q") ?? undefined,
    page: page.page,
    pageSize: page.pageSize,
  });
  return { data: result.rows, meta: pageMeta(page, result.total) };
});

export const POST = withAuth({ capability: "imports:write" }, async ({ req, actor }) => {
  rateLimit(`imports:${actor.userId}`, 30, 60 * 60 * 1000);
  let form: FormData;
  try {
    form = await req.formData();
  } catch {
    throw validation("Submit the statement as multipart form data with a 'file' field");
  }
  const file = form.get("file");
  if (!file || typeof file === "string") throw validation("Attach a CSV file in the 'file' field");
  if (file.size > 5 * 1024 * 1024) {
    throw validation("Statement files are limited to 5 MB");
  }
  const buffer = Buffer.from(await file.arrayBuffer());
  const result = await uploadStatementImport(actor, {
    filename: file.name || "statement.csv",
    size: buffer.byteLength,
    buffer,
  });
  return NextResponse.json({ data: result }, { status: 201 });
});

void importMappingSchema;
void clientIp;
