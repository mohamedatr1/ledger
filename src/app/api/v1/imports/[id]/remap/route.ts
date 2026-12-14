import { remapImport } from "@/server/imports";
import { readJson, withAuth } from "@/server/http";
import { importMappingSchema } from "@/server/schemas";

export const POST = withAuth({ capability: "imports:write" }, async ({ req, actor, params }) => {
  const body = await readJson(req, importMappingSchema);
  return { data: await remapImport(actor, params.id, body) };
});
