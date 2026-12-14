import { confirmImport } from "@/server/imports";
import { readJson, withAuth } from "@/server/http";
import { importConfirmSchema } from "@/server/schemas";

export const POST = withAuth({ capability: "imports:write" }, async ({ req, actor, params }) => {
  const body = await readJson(req, importConfirmSchema);
  return { data: await confirmImport(actor, params.id, { skipInvalid: body.skipInvalid }) };
});
