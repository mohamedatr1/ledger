import { rotateWebhookSecret } from "@/server/orgs";
import { withAuth } from "@/server/http";

export const POST = withAuth({ capability: "org:manage" }, async ({ actor }) => {
  return { data: { webhookSecret: rotateWebhookSecret(actor) } };
});
