import type { Tx } from "@/lib/db";
import { can, scopeFor, type Principal } from "@/lib/rbac/authz";

/**
 * Service requests: anyone with a login asks a department for something and follows it until it is
 * decided. The department's head assigns it, the assigned person appraises it, and somebody else decides.
 */
export const SERVICE_STATUS: Record<string, { label: string; tone: "mint" | "ocean" | "amber" | "grey" }> = {
  received: { label: "Received", tone: "grey" }, pending: { label: "Pending", tone: "ocean" }, under_review: { label: "Under review", tone: "amber" },
  approved: { label: "Approved", tone: "mint" }, rejected: { label: "Rejected", tone: "amber" }, withdrawn: { label: "Withdrawn", tone: "grey" },
};
export const RECOMMENDATIONS: Record<string, string> = { approve: "Approve", approve_in_part: "Approve in part", reject: "Reject" };
export const OPEN = ["received", "pending", "under_review"];
export const SERVICE = {
  create: "requests.service.create", work: "requests.service.submit", view: "requests.service.view", decide: "requests.service.approve",
} as const;

export type ServiceRow = {
  id: string; number: string; subject: string; details: string; urgent: boolean; needed_by: string | null; status: string;
  requested_by: string; requester: string; requester_unit: string | null; requested_at: Date; department_id: string; department: string;
  assigned_to: string | null; assignee: string | null; assigned_at: Date | null; recommendation: string | null; findings: string | null;
  estimated_cost_minor: string | null; appraised_by: string | null; appraiser: string | null; appraised_at: Date | null;
  decided_by: string | null; decider: string | null; decided_at: Date | null; decision_note: string | null;
};

/** Requests this person may see: their own, ones assigned to them, and their department's if they hold that permission. */
export async function listService(tx: Tx, p: Principal, o: { id?: string; mine?: boolean; desk?: boolean; open?: boolean; limit?: number } = {}) {
  const units = new Set<string>();
  let all = false;
  if (!o.mine) for (const perm of [SERVICE.view, SERVICE.decide]) {
    const s = scopeFor(p, perm);
    if (s === "all") all = true; else s.forEach((u) => units.add(u));
  }
  return tx<ServiceRow[]>`
    SELECT r.id, r.number, r.subject, r.details, r.urgent, r.needed_by::text, r.status, r.requested_by, ru.display_name AS requester, hu.name AS requester_unit,
           r.requested_at, r.department_id, d.name AS department, r.assigned_to, au.display_name AS assignee, r.assigned_at, r.recommendation, r.findings,
           r.estimated_cost_minor::text, r.appraised_by, pu.display_name AS appraiser, r.appraised_at, r.decided_by, du.display_name AS decider, r.decided_at, r.decision_note
      FROM service_requests r JOIN org_units d ON d.id = r.department_id JOIN users ru ON ru.id = r.requested_by
      LEFT JOIN persons rp ON rp.id = ru.person_id LEFT JOIN org_units hu ON hu.id = rp.home_org_unit_id
      LEFT JOIN users au ON au.id = r.assigned_to LEFT JOIN users pu ON pu.id = r.appraised_by LEFT JOIN users du ON du.id = r.decided_by
     WHERE ((${!o.desk} AND r.requested_by = ${p.userId})
            OR (${!o.mine} AND (r.assigned_to = ${p.userId} OR ${all} OR r.department_id = ANY(${[...units]}::uuid[]))))
       AND (${o.id ?? null}::uuid IS NULL OR r.id = ${o.id ?? null}::uuid)
       AND (${o.open ?? null}::boolean IS NULL OR (r.status = ANY(${OPEN}::text[])) = ${o.open ?? null}::boolean)
     ORDER BY (r.status = ANY(${OPEN}::text[])) DESC, r.urgent DESC, r.requested_at DESC LIMIT ${o.limit ?? 200}`;
}

type Core = Pick<ServiceRow, "status" | "requested_by" | "department_id" | "assigned_to" | "appraised_by">;

/** What this person can do with a request now. The database refuses the same things again. */
export function serviceActions(p: Principal, r: Core) {
  const open = OPEN.includes(r.status);
  const mine = r.requested_by === p.userId;
  const desk = !mine && can(p, SERVICE.decide, { orgUnitId: r.department_id });
  const assignee = !mine && r.assigned_to === p.userId;
  const appraised = !!r.appraised_by;
  return {
    assign: open && desk,
    refer: open && desk,
    start: assignee && r.status === "pending",
    appraise: assignee && r.status === "under_review" && !appraised,
    decide: desk && r.status === "under_review" && appraised && r.appraised_by !== p.userId,
    /** Turning a request away before any appraisal (sent in error, a duplicate). */
    rejectEarly: open && desk && !appraised,
    withdraw: open && mine,
    /** The department may keep a note to itself; the requester's notes are seen by all. */
    note: r.status !== "withdrawn" && (desk || assignee || (mine && open)),
    internal: desk || assignee,
    /** Findings, costs and internal notes are the department's, never the requester's. */
    seesInternal: !mine,
  };
}

export type ServiceEvent = { id: string; kind: string; note: string | null; internal: boolean; to_user: string | null; to_unit: string | null; by: string | null; at: Date };
export async function serviceEvents(tx: Tx, requestId: string, seesInternal: boolean) {
  return tx<ServiceEvent[]>`
    SELECT e.id::text, e.kind, e.note, e.internal, tu.display_name AS to_user, o.name AS to_unit, u.display_name AS by, e.occurred_at AS at
      FROM service_request_events e LEFT JOIN users u ON u.id = e.actor_user_id LEFT JOIN users tu ON tu.id = e.to_user_id
      LEFT JOIN org_units o ON o.id = e.to_unit_id
     WHERE e.request_id = ${requestId} AND (${seesInternal} OR NOT e.internal) ORDER BY e.id`;
}

/** Units that answer service requests. */
export async function departments(tx: Tx) {
  return tx<{ id: string; name: string; code: string }[]>`
    SELECT id, name, code FROM org_units WHERE status = 'active' AND kind IN ('department','secretariat','diocese')
     ORDER BY (kind = 'diocese'), name`;
}

export async function addServiceEvent(tx: Tx, requestId: string, actor: string, kind: string,
  o: { note?: string | null; internal?: boolean; toUser?: string | null; toUnit?: string | null } = {}) {
  await tx`INSERT INTO service_request_events (tenant_id, request_id, kind, note, internal, to_user_id, to_unit_id, actor_user_id)
           VALUES (app_tenant_id(), ${requestId}, ${kind}, ${o.note ?? null}, ${o.internal ?? false}, ${o.toUser ?? null}, ${o.toUnit ?? null}, ${actor})`;
}
