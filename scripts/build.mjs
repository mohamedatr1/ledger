/**
 * Production build with a bounded Node heap.
 *
 * Next.js can reserve more virtual memory than small Windows CI/dev hosts can
 * commit, even when the actual heap is small. A 1 GB cap keeps the build
 * reproducible on those machines; hosts that need more can set
 * LEDGER_BUILD_HEAP_MB.
 */
import { spawnSync } from "node:child_process";

const heapMb = process.env.LEDGER_BUILD_HEAP_MB ?? "1024";
const current = process.env.NODE_OPTIONS ?? "";
const nodeOptions = /--max-old-space-size=/.test(current)
  ? current
  : `${current} --max-old-space-size=${heapMb}`.trim();

const result = spawnSync(
  process.execPath,
  ["node_modules/next/dist/bin/next", "build"],
  {
    stdio: "inherit",
    env: { ...process.env, NODE_OPTIONS: nodeOptions },
  },
);

if (result.error) {
  console.error(result.error);
  process.exit(1);
}
process.exit(result.status ?? 1);
