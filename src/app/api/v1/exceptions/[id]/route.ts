import { getException, updateException } from "@/server/exceptions";
import { readJson, withAuth } from "@/server/http";
import { exceptionUpdateSchema } from "@/server/schemas";

export const GET = withAuth({ capability: "exceptions:read" }, async ({ actor, params }) => {
  return { data: await getException(actor, params.id) };
});

export const PATCH = withAuth({ capability: "exceptions:write" }, async ({ req, actor, params }) => {
  const body = await readJson(req, exceptionUpdateSchema);
  await updateException(actor, params.id, body);
  return { data: await getException(actor, params.id) };
});
