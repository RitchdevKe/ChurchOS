import type { Tx } from "@/lib/db";

export type AuditFilters = { action?: string; actor?: string; outcome?: string; from?: string; to?: string };
export type AuditEvent = {
  id: string; occurred_at: Date; actor: string | null; action: string; entity_type: string; entity_id: string | null;
  outcome: string; details: Record<string, unknown>;
};

const first = (value: unknown) => {
  const v: unknown = Array.isArray(value) ? value[0] : value;
  return typeof v === "string" ? v.trim() : "";
};

function date(value: unknown) {
  const s = first(value);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s) || s.startsWith("0000-")) return undefined;
  const d = new Date(s + "T00:00:00Z");
  return Number.isFinite(d.getTime()) && d.toISOString().startsWith(s) ? s : undefined;
}

export function auditFilters(input: Record<string, unknown>): AuditFilters {
  const actor = first(input.actor);
  const outcome = first(input.outcome);
  return {
    action: first(input.action).slice(0, 120) || undefined,
    actor: /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(actor) ? actor : undefined,
    outcome: ["success", "failure", "denied"].includes(outcome) ? outcome : undefined,
    from: date(input.from),
    to: date(input.to),
  };
}

export function auditSnapshot(input: unknown) {
  const value = first(input);
  return /^\d{1,19}$/.test(value) && BigInt(value) <= 9223372036854775807n ? value : null;
}

/** Filtered audit events, newest first. Dates are whole days in the tenant's timezone. */
export function queryAudit(tx: Tx, f: AuditFilters, tz: string, limit: number, offset = 0, through: string | null = null) {
  const action = f.action?.trim() ? f.action.trim().replace(/[%_\\]/g, "\\$&") + "%" : null;
  const { actor = null, from = null, to = null, outcome = null } = f;
  return tx<AuditEvent[]>`
    SELECT e.id, e.occurred_at, u.display_name AS actor, e.action, e.entity_type, e.entity_id, e.outcome, e.details
      FROM audit_events e LEFT JOIN users u ON u.id = e.actor_user_id
     WHERE (${action}::text IS NULL OR e.action ILIKE ${action}::text)
       AND (${actor}::uuid IS NULL OR e.actor_user_id = ${actor}::uuid)
       AND (${outcome}::text IS NULL OR e.outcome = ${outcome}::text)
       AND (${from}::date IS NULL OR e.occurred_at >= (${from}::date)::timestamp AT TIME ZONE ${tz})
       AND (${to}::date IS NULL OR e.occurred_at < ((${to}::date) + 1)::timestamp AT TIME ZONE ${tz})
       AND (${through}::bigint IS NULL OR e.id <= ${through}::bigint)
     ORDER BY e.id DESC LIMIT ${limit} OFFSET ${offset}`;
}
