export type IconName =
  | "overview"
  | "customers"
  | "invoices"
  | "payments"
  | "imports"
  | "reconciliation"
  | "exceptions"
  | "reports"
  | "audit"
  | "settings"
  | "organizations"
  | "plus"
  | "arrow-left"
  | "check"
  | "alert";

const PATHS: Record<IconName, string> = {
  overview: "M3 10.5 12 3l9 7.5M5 9.5V21h14V9.5M9.5 21v-6h5v6",
  customers: "M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2M9 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8ZM22 21v-2a4 4 0 0 0-3-3.87M16 3.13a4 4 0 0 1 0 7.75",
  invoices: "M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8l-6-6ZM14 2v6h6M8 13h8M8 17h5",
  payments: "M2 7h20v11a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V7ZM2 7l3-4h14l3 4M2 11h20",
  imports: "M12 16V4M7 9l5-5 5 5M4 16v3a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-3",
  reconciliation: "M8 3v6a3 3 0 0 0 3 3h7M14 8l4 4-4 4M16 21v-6a3 3 0 0 0-3-3H6M10 16l-4-4 4-4",
  exceptions: "M12 3 2 21h20L12 3ZM12 9v5M12 18h.01",
  reports: "M3 21h18M6 17V9M11 17V5M16 17v-6M21 17V8",
  audit: "M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10ZM9 12l2 2 4-4",
  settings: "M4 6h10M18 6h2M4 12h2M10 12h10M4 18h8M16 18h4M14 4v4M6 10v4M12 16v4",
  organizations: "M3 21h18M5 21V5a2 2 0 0 1 2-2h6a2 2 0 0 1 2 2v16M15 9h4a2 2 0 0 1 2 2v10M9 7h2M9 11h2M9 15h2",
  plus: "M12 5v14M5 12h14",
  "arrow-left": "M19 12H5M12 19l-7-7 7-7",
  check: "M20 6 9 17l-5-5",
  alert: "M12 9v4M12 17h.01M10.3 3.9 1.8 18a2 2 0 0 0 1.7 3h17a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0Z",
};

export function Icon({ name, size = 16 }: { name: IconName; size?: number }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.6"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
    >
      <path d={PATHS[name]} />
    </svg>
  );
}
