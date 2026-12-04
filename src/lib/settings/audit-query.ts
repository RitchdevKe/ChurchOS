import type { Tx } from "@/lib/db";

export type AuditFilters = { action?: string; actor?: string; outcome?: string; from?: string; to?: string };
export type AuditEvent = {
  id: string; occurred_at: Date; actor: string | null; action: string; entity_type: string; entity_id: string | null;
  outcome: string; details: Record<string, unknown>;
};

const date = (s?: string) => (s && /^\d{4}-\d{2}-\d{2}$/.test(s) ? s : null);
const uuid = (s?: string) => (s && /^[0-9a-f-]{36}$/i.test(s) ? s : null);

/** Filtered audit events, newest first. Dates are whole days in the tenant's timezone. */
export function queryAudit(tx: Tx, f: AuditFilters, tz: string, limit: number, offset = 0) {
  const action = f.action?.trim() ? f.action.trim().replace(/[%_\\]/g, "\\$&") + "%" : null;
  const outcome = ["success", "failure", "denied"].includes(f.outcome ?? "") ? f.outcome! : null;
  return tx<AuditEvent[]>`
    SELECT e.id, e.occurred_at, u.display_name AS actor, e.action, e.entity_type, e.entity_id, e.outcome, e.details
      FROM audit_events e LEFT JOIN users u ON u.id = e.actor_user_id
     WHERE (${action}::text IS NULL OR e.action ILIKE ${action}::text)
       AND (${uuid(f.actor)}::uuid IS NULL OR e.actor_user_id = ${uuid(f.actor)}::uuid)
       AND (${outcome}::text IS NULL OR e.outcome = ${outcome}::text)
       AND (${date(f.from)}::date IS NULL OR e.occurred_at >= (${date(f.from)}::date)::timestamp AT TIME ZONE ${tz})
       AND (${date(f.to)}::date IS NULL OR e.occurred_at < ((${date(f.to)}::date) + 1)::timestamp AT TIME ZONE ${tz})
     ORDER BY e.id DESC LIMIT ${limit} OFFSET ${offset}`;
}
