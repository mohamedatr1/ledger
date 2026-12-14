import { cancelImport } from "@/server/imports";
import { withAuth } from "@/server/http";

export const POST = withAuth({ capability: "imports:write" }, async ({ actor, params }) => {
  await cancelImport(actor, params.id);
  return { data: { ok: true } };
});
