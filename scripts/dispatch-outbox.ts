import { closeDb } from "@/db";
import { dispatchOutbox, outboxBacklog } from "@/server/outbox";

async function main() {
  try {
    process.loadEnvFile?.(".env.local");
  } catch {
    // optional
  }
  const before = await outboxBacklog();
  const result = await dispatchOutbox(1000);
  const after = await outboxBacklog();
  console.log(JSON.stringify({ before, ...result, after }, null, 2));
  await closeDb();
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
