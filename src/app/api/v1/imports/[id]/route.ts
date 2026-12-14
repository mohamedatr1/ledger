import { getImport } from "@/server/imports";
import { withAuth } from "@/server/http";

export const GET = withAuth({ capability: "imports:read" }, async ({ actor, params }) => {
  return { data: await getImport(actor, params.id) };
});
