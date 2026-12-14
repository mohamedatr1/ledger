export const ROLES = ["owner", "admin", "controller", "analyst", "viewer"] as const;
export type Role = (typeof ROLES)[number];

export const CAPABILITIES = [
  "org:read",
  "org:manage",
  "members:manage",
  "audit:read",
  "customers:read",
  "customers:write",
  "invoices:read",
  "invoices:write",
  "payments:read",
  "payments:write",
  "ledger:read",
  "ledger:post",
  "imports:read",
  "imports:write",
  "reconciliation:read",
  "reconciliation:write",
  "exceptions:read",
  "exceptions:write",
  "reports:read",
] as const;
export type Capability = (typeof CAPABILITIES)[number];

const ALL: Capability[] = [...CAPABILITIES];

const READ_ONLY: Capability[] = [
  "org:read",
  "customers:read",
  "invoices:read",
  "payments:read",
  "imports:read",
  "reconciliation:read",
  "exceptions:read",
  "reports:read",
];

export const ROLE_CAPABILITIES: Record<Role, Capability[]> = {
  owner: ALL,
  admin: [...ALL],
  controller: [
    ...READ_ONLY,
    "customers:write",
    "invoices:write",
    "payments:write",
    "imports:write",
    "reconciliation:write",
    "exceptions:write",
    "ledger:read",
    "audit:read",
    "ledger:post",
  ],
  analyst: [...READ_ONLY, "imports:write", "exceptions:write", "customers:write"],
  viewer: READ_ONLY,
};

// Owner has every capability including destructive org management.
ROLE_CAPABILITIES.owner = Array.from(new Set([...ALL]));

export function can(role: Role, capability: Capability): boolean {
  return ROLE_CAPABILITIES[role]?.includes(capability) ?? false;
}

export function assertCan(role: Role, capability: Capability): void {
  if (!can(role, capability)) {
    const err = new Error(`Missing permission: ${capability}`) as Error & { permission?: boolean };
    err.permission = true;
    throw err;
  }
}

export function capabilitiesFor(role: Role): Capability[] {
  return ROLE_CAPABILITIES[role] ?? [];
}

export const ROLE_DESCRIPTIONS: Record<Role, string> = {
  owner: "Full control, including organization settings and membership.",
  admin: "All operational access plus organization settings and membership.",
  controller: "Financial operations, reconciliation, imports and audit history.",
  analyst: "Imports, draft invoices, exception handling and read access.",
  viewer: "Read-only access to operational data and reports.",
};
