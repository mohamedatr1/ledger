import { AppError } from "@/lib/errors";
import { can, type Capability, type Role } from "@/lib/rbac";

/**
 * The minimum identity a domain service needs. API handlers construct this
 * from the authenticated session; services never accept an org id from the
 * client without it having been resolved through membership.
 */
export interface ServiceActor {
  userId: string;
  userName: string;
  orgId: string;
  role: Role;
}

export function requireCapability(actor: ServiceActor, capability: Capability): void {
  if (!can(actor.role, capability)) {
    throw new AppError(
      "forbidden",
      403,
      `Your role (${actor.role}) does not permit ${capability.replace(":", " ")}`,
    );
  }
}

export function assertTenant(actor: ServiceActor, orgId: string): void {
  if (actor.orgId !== orgId) {
    throw new AppError("not_found", 404, "Resource not found");
  }
}
