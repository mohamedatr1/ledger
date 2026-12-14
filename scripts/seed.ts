import { seedDemoData } from "@/db/seed";

async function main() {
  try {
    process.loadEnvFile?.(".env.local");
  } catch {
    // optional
  }
  if (process.env.NODE_ENV === "production" && process.env.LEDGER_ALLOW_DEMO_SEED !== "1") {
    console.error("Refusing to seed demo credentials in production. Set LEDGER_ALLOW_DEMO_SEED=1 only for a controlled demo.");
    process.exit(1);
  }
  const result = await seedDemoData();
  if (!result.seeded) {
    console.log("Demo data already present — nothing to do.");
  } else {
    console.log("Seeded Ledger demo data.");
    console.log("Users: ada@northwind.test (owner), marcus@northwind.test (controller),");
    console.log("       priya@northwind.test (analyst), tom@northwind.test (viewer)");
    console.log("       sofia@harbor.test (owner, separate organization)");
    console.log("Password for all demo users: ledger-demo-2026");
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
