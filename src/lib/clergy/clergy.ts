import type { Tx } from "@/lib/db";
import { can, scopeFor, type Principal } from "@/lib/rbac/authz";

/** Clergy status through ministry, monthly allowances and what is known when a priest dies. */
export const CLERGY_STATUS: Record<string, { label: string; tone: "mint" | "ocean" | "amber" | "grey" }> = {
  ministry: { label: "In ministry", tone: "mint" }, studies: { label: "On studies", tone: "ocean" }, sabbatical: { label: "On sabbatical", tone: "ocean" },
  sick_leave: { label: "Sick leave", tone: "amber" }, leave: { label: "On leave", tone: "ocean" }, retired: { label: "Retired", tone: "grey" },
  deceased: { label: "Deceased", tone: "grey" },
};
/** Statuses somebody can choose. A death has its own two-person step. */
export const CHOOSABLE = Object.fromEntries(Object.entries(CLERGY_STATUS).filter(([k]) => k !== "deceased").map(([k, v]) => [k, v.label]));
export const ALLOWANCE_KINDS: Record<string, string> = {
  upkeep: "Monthly upkeep", housing: "Housing", transport: "Transport", medical: "Medical", retirement: "Retirement support", studies: "Studies", other: "Other",
};
export const CLERGY = { view: "welfare.clergy.view", create: "welfare.clergy.create", approve: "welfare.clergy.approve", export: "welfare.clergy.export" } as const;

/** Allowances run in whole months: a month is written "2026-12". */
export const isMonth = (m: string) => /^\d{4}-(0[1-9]|1[0-2])$/.test(m);
export const monthStart = (m: string) => `${m}-01`;
export function nextMonth(m: string) {
  const [y, n] = m.split("-").map(Number);
  return n === 12 ? `${y + 1}-01` : `${y}-${String(n + 1).padStart(2, "0")}`;
}
export function monthLabel(m: string) {
  return new Intl.DateTimeFormat("en-GB", { month: "long", year: "numeric", timeZone: "UTC" }).format(new Date(`${m}-01T00:00:00Z`));
}
/** The last month an allowance is paid, from the date it stops (always the first of a month). */
export function lastMonth(validTo: string) {
  const d = new Date(`${validTo}T00:00:00Z`);
  d.setUTCDate(0);
  return d.toISOString().slice(0, 7);
}

export type ClergyRow = {
  id: string; name: string; unit_id: string; unit: string; person_status: string; status: string | null; since: string | null;
  expected_return_on: string | null; place: string | null; monthly_minor: string; death: string | null;
};
export async function listClergy(tx: Tx, p: Principal, today: string, personId?: string) {
  const scope = scopeFor(p, CLERGY.view);
  return tx<ClergyRow[]>`
    SELECT pe.id, concat_ws(' ', pe.title, pe.full_name) AS name, o.id AS unit_id, o.name AS unit, pe.status AS person_status,
           CASE WHEN pe.status = 'deceased' THEN 'deceased' ELSE s.status END AS status, s.valid_from::text AS since, s.expected_return_on::text, s.place,
           coalesce((SELECT sum(a.monthly_minor) FROM clergy_allowances a WHERE a.person_id = pe.id AND a.status = 'approved'
                       AND a.valid_from <= ${today}::date AND (a.valid_to IS NULL OR a.valid_to > ${today}::date)), 0)::text AS monthly_minor,
           (SELECT d.status FROM clergy_deaths d WHERE d.person_id = pe.id AND d.status <> 'cancelled') AS death
      FROM persons pe JOIN org_units o ON o.id = coalesce(pe.home_org_unit_id, tenant_root_unit(pe.tenant_id))
      LEFT JOIN clergy_statuses s ON s.person_id = pe.id AND s.valid_to IS NULL
     WHERE pe.category = 'clergy' AND (${personId ?? null}::uuid IS NULL OR pe.id = ${personId ?? null}::uuid)
       AND (${scope === "all"} OR o.id = ANY(${scope === "all" ? [] : [...scope]}::uuid[]))
     ORDER BY (pe.status = 'deceased'), pe.full_name`;
}

export async function statusHistory(tx: Tx, personId: string) {
  return tx<{ id: string; status: string; valid_from: string; valid_to: string | null; expected_return_on: string | null; place: string | null; reference: string | null; note: string | null; by: string }[]>`
    SELECT s.id, s.status, s.valid_from::text, s.valid_to::text, s.expected_return_on::text, s.place, s.reference, s.note, u.display_name AS by
      FROM clergy_statuses s JOIN users u ON u.id = s.created_by WHERE s.person_id = ${personId} ORDER BY s.valid_from DESC`;
}

export type AllowanceRow = {
  id: string; person_id: string; person: string; unit_id: string; unit: string; clergy_status: string | null; kind: string; monthly_minor: string; valid_from: string; valid_to: string | null;
  status: string; note: string | null; requested_by: string; requester: string; decider: string | null; decision_note: string | null; end_reason: string | null;
};
/** Allowances this person may see; `month` keeps the approved ones paid in that month. */
export async function listAllowances(tx: Tx, p: Principal, o: { personId?: string; month?: string; pending?: boolean; permission?: string } = {}) {
  const scope = scopeFor(p, o.permission ?? CLERGY.view);
  const day = o.month ? monthStart(o.month) : null;
  return tx<AllowanceRow[]>`
    SELECT a.id, a.person_id, concat_ws(' ', pe.title, pe.full_name) AS person, u.id AS unit_id, u.name AS unit,
           (SELECT s.status FROM clergy_statuses s WHERE s.person_id = pe.id AND s.valid_to IS NULL) AS clergy_status,
           a.kind, a.monthly_minor::text, a.valid_from::text, a.valid_to::text, a.status, a.note, a.requested_by, r.display_name AS requester,
           d.display_name AS decider, a.decision_note, a.end_reason
      FROM clergy_allowances a JOIN persons pe ON pe.id = a.person_id JOIN org_units u ON u.id = coalesce(pe.home_org_unit_id, tenant_root_unit(pe.tenant_id))
      JOIN users r ON r.id = a.requested_by LEFT JOIN users d ON d.id = a.decided_by
     WHERE (${scope === "all"} OR u.id = ANY(${scope === "all" ? [] : [...scope]}::uuid[]))
       AND (${o.personId ?? null}::uuid IS NULL OR a.person_id = ${o.personId ?? null}::uuid)
       AND (NOT ${!!o.pending} OR a.status = 'requested')
       AND (${day}::date IS NULL OR (a.status = 'approved' AND a.valid_from <= ${day}::date AND (a.valid_to IS NULL OR a.valid_to > ${day}::date)))
     ORDER BY pe.full_name, a.kind, a.valid_from DESC`;
}

export type Closure = { done: string[]; todo: { text: string; href?: string }[] };
export type DeathRow = { id: string; status: string; died_on: string; reference: string | null; note: string | null; reported_by: string; reporter: string; decider: string | null; decided_at: Date | null; closure: Closure | null };
export async function deathOf(tx: Tx, personId: string) {
  const [d] = await tx<DeathRow[]>`
    SELECT d.id, d.status, d.died_on::text, d.reference, d.note, d.reported_by, r.display_name AS reporter, c.display_name AS decider, d.decided_at, d.closure
      FROM clergy_deaths d JOIN users r ON r.id = d.reported_by LEFT JOIN users c ON c.id = d.decided_by
     WHERE d.person_id = ${personId} AND d.status <> 'cancelled'`;
  return d ?? null;
}

/** What waits for this person's decision: allowances and death reports entered by someone else. */
export async function clergyApprovals(tx: Tx, p: Principal) {
  if (!can(p, CLERGY.approve)) return { allowances: [], deaths: [] };
  const scope = scopeFor(p, CLERGY.approve);
  const allowances = await tx<{ id: string; person_id: string; person: string; kind: string; amount: string; who: string; since: string }[]>`
    SELECT a.id, a.person_id, concat_ws(' ', pe.title, pe.full_name) AS person, a.kind, a.monthly_minor::text AS amount, u.display_name AS who, a.requested_at::text AS since
      FROM clergy_allowances a JOIN persons pe ON pe.id = a.person_id JOIN users u ON u.id = a.requested_by
     WHERE a.status = 'requested' AND a.requested_by <> ${p.userId} AND pe.id NOT IN (SELECT x.person_id FROM users x WHERE x.id = ${p.userId} AND x.person_id IS NOT NULL)
       AND (${scope === "all"} OR coalesce(pe.home_org_unit_id, tenant_root_unit(pe.tenant_id)) = ANY(${scope === "all" ? [] : [...scope]}::uuid[]))`;
  const deaths = await tx<{ id: string; person_id: string; person: string; who: string; since: string }[]>`
    SELECT d.id, d.person_id, concat_ws(' ', pe.title, pe.full_name) AS person, u.display_name AS who, d.reported_at::text AS since
      FROM clergy_deaths d JOIN persons pe ON pe.id = d.person_id JOIN users u ON u.id = d.reported_by
     WHERE d.status = 'reported' AND d.reported_by <> ${p.userId}
       AND (${scope === "all"} OR coalesce(pe.home_org_unit_id, tenant_root_unit(pe.tenant_id)) = ANY(${scope === "all" ? [] : [...scope]}::uuid[]))`;
  return { allowances, deaths };
}
