import { addExceptionComment, getException } from "@/server/exceptions";
import { readJson, withAuth } from "@/server/http";
import { commentSchema } from "@/server/schemas";

export const POST = withAuth({ capability: "exceptions:write" }, async ({ req, actor, params }) => {
  const body = await readJson(req, commentSchema);
  await addExceptionComment(actor, params.id, body.body);
  return { data: await getException(actor, params.id) };
});
