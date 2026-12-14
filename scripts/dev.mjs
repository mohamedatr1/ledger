/**
 * Development server with a bounded Node heap.
 *
 * On small Windows dev hosts an unbounded Turbopack/Node heap can exhaust
 * the commit limit and the process is killed without a clean exit, which
 * looks like the dev server "starting and stopping by itself". A 1 GB cap
 * (override with LEDGER_DEV_HEAP_MB) keeps it reproducible; extra CLI args
 * are forwarded, e.g. `npm run dev -- -p 3001`.
 */
import { spawn } from "node:child_process";

const heapMb = process.env.LEDGER_DEV_HEAP_MB ?? "1024";
const current = process.env.NODE_OPTIONS ?? "";
const nodeOptions = /--max-old-space-size=/.test(current)
  ? current
  : `${current} --max-old-space-size=${heapMb}`.trim();

const child = spawn(
  process.execPath,
  ["node_modules/next/dist/bin/next", "dev", ...process.argv.slice(2)],
  {
    stdio: "inherit",
    env: { ...process.env, NODE_OPTIONS: nodeOptions },
  },
);

child.on("error", (err) => {
  console.error(err);
  process.exit(1);
});

// Forward termination signals so Ctrl+C / harness stops reach Next cleanly.
for (const signal of ["SIGINT", "SIGTERM"]) {
  process.on(signal, () => {
    if (!child.killed) child.kill(signal);
  });
}

child.on("exit", (code, signal) => {
  if (signal) {
    process.exit(code ?? 1);
  }
  process.exit(code ?? 1);
});
