import type { Tx } from "@/lib/db";

export type AuditInput = {
  action: string;            // e.g. "auth.sign_in", "registration.org_unit.create"
  entityType: string;
  entityId?: string | null;
  outcome?: "success" | "failure" | "denied";
  details?: Record<string, unknown>;
  actorUserId?: string | null;
  ip?: string | null;
  userAgent?: string | null;
};

/** Append to the tenant's hash-chained audit log (inside withTenant). */
export async function audit(tx: Tx, e: AuditInput) {
  await tx`
    INSERT INTO audit_events (tenant_id, actor_user_id, action, entity_type, entity_id, outcome, details, ip, user_agent)
    VALUES (app_tenant_id(), ${e.actorUserId ?? null}::uuid, ${e.action}, ${e.entityType}, ${e.entityId ?? null},
            ${e.outcome ?? "success"}, ${tx.json((e.details ?? {}) as never)}, ${e.ip ?? null}, ${e.userAgent ?? null})`;
}
