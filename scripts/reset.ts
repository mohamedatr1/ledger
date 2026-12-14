import { closeDb, resetDatabase } from "@/db";

async function main() {
  try {
    process.loadEnvFile?.(".env.local");
  } catch {
    // optional
  }
  if (process.env.NODE_ENV === "production" && process.env.LEDGER_ALLOW_DB_RESET !== "1") {
    console.error("Refusing to reset a database with NODE_ENV=production.");
    process.exit(1);
  }
  await resetDatabase();
  await closeDb();
  console.log("Database schema reset and migrations applied.");
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
