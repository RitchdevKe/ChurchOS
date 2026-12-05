import type { Tx } from "@/lib/db";
import { entityFilter, type Principal } from "@/lib/rbac/authz";

/**
 * Where a permission reaches: the whole diocese, some units, or some books (a grant scoped to
 * a financial entity, e.g. the diocesan accountant on the Curia books, reaches the unit those books report for).
 */
const reach = (p: Principal, permission: string) => {
  const f = entityFilter(p, permission);
  return { all: f.all, units: f.units, entities: f.entities, any: f.any };
};

export type StudyRow = {
  id: string; person_id: string; student: string; title: string | null; student_type: string; org_unit_id: string; unit: string;
  institution_name: string; country: string; city: string | null; level: string; field: string; start_on: string; expected_end_on: string;
  ended_on: string | null; status: string; status_note: string | null; funding: string; sponsor_name: string | null;
  sponsor_reference: string | null; sponsor_covers: string | null; currency: string; annual_budget_minor: string | null;
  spent_year_kes_minor: string; sponsor_year_kes_minor: string; awaiting: number; reports_overdue: number; next_report_due: string | null;
  covered: boolean;
};

/** Studies the principal may see, with this year's spending and report status. */
export async function listStudies(tx: Tx, p: Principal, o: { id?: string; open?: boolean; personId?: string; year: string; today: string }) {
  const r = reach(p, "welfare.study.view");
  return tx<StudyRow[]>`
    SELECT s.id, s.person_id, pe.full_name AS student, pe.title, s.student_type, s.org_unit_id, u.name AS unit, s.institution_name,
           s.country, s.city, s.level, s.field, s.start_on::text, s.expected_end_on::text, s.ended_on::text, s.status, s.status_note,
           s.funding, s.sponsor_name, s.sponsor_reference, s.sponsor_covers, s.currency, s.annual_budget_minor::text,
           coalesce((SELECT sum(e.amount_kes_minor) FROM welfare_expenses e WHERE e.programme_id = s.id AND e.paid_by = 'diocese'
                      AND e.status = 'paid' AND to_char(e.incurred_on, 'YYYY') = ${o.year}), 0)::text AS spent_year_kes_minor,
           coalesce((SELECT sum(e.amount_kes_minor) FROM welfare_expenses e WHERE e.programme_id = s.id AND e.paid_by = 'sponsor'
                      AND to_char(e.incurred_on, 'YYYY') = ${o.year}), 0)::text AS sponsor_year_kes_minor,
           (SELECT count(*) FROM welfare_expenses e WHERE e.programme_id = s.id AND e.status IN ('requested','approved'))::int AS awaiting,
           (SELECT count(*) FROM study_reports r WHERE r.programme_id = s.id AND r.submitted_on IS NULL AND r.due_on < ${o.today}::date)::int AS reports_overdue,
           (SELECT min(r.due_on) FROM study_reports r WHERE r.programme_id = s.id AND r.submitted_on IS NULL)::text AS next_report_due,
           EXISTS (SELECT 1 FROM medical_cover c WHERE c.person_id = s.person_id AND c.valid_from <= ${o.today}::date
                    AND (c.valid_to IS NULL OR c.valid_to > ${o.today}::date)) AS covered
      FROM study_programmes s
      JOIN persons pe ON pe.id = s.person_id
      JOIN org_units u ON u.id = s.org_unit_id
     WHERE (${r.all} OR s.org_unit_id = ANY(${r.units}::uuid[])
            OR s.org_unit_id IN (SELECT reporting_org_unit_id FROM financial_entities WHERE id = ANY(${r.entities}::uuid[])))
       AND (${o.id ?? null}::uuid IS NULL OR s.id = ${o.id ?? null}::uuid)
       AND (${o.personId ?? null}::uuid IS NULL OR s.person_id = ${o.personId ?? null}::uuid)
       AND (${!!o.open} = false OR s.status IN ('planned','active','suspended'))
     ORDER BY (s.status IN ('planned','active','suspended')) DESC, s.student_type, pe.full_name, s.start_on DESC`;
}

export type ReportRow = {
  id: string; programme_id: string; student: string; kind: string; period_label: string; due_on: string; submitted_on: string | null;
  note: string | null; sponsor_name: string | null; funding: string;
};
export async function listReports(tx: Tx, p: Principal, o: { programmeId?: string; pendingOnly?: boolean }) {
  const r = reach(p, "welfare.study.view");
  return tx<ReportRow[]>`
    SELECT r.id, r.programme_id, pe.full_name AS student, r.kind, r.period_label, r.due_on::text, r.submitted_on::text, r.note,
           s.sponsor_name, s.funding
      FROM study_reports r JOIN study_programmes s ON s.id = r.programme_id JOIN persons pe ON pe.id = s.person_id
     WHERE (${r.all} OR s.org_unit_id = ANY(${r.units}::uuid[])
            OR s.org_unit_id IN (SELECT reporting_org_unit_id FROM financial_entities WHERE id = ANY(${r.entities}::uuid[])))
       AND (${o.programmeId ?? null}::uuid IS NULL OR r.programme_id = ${o.programmeId ?? null}::uuid)
       AND (${!!o.pendingOnly} = false OR r.submitted_on IS NULL)
     ORDER BY (r.submitted_on IS NULL) DESC, r.due_on`;
}

export type ExpenseRow = {
  id: string; number: string; domain: string; category: string; person_id: string; person: string; programme_id: string | null;
  institution_name: string | null; country: string | null; scheme_id: string | null; scheme: string | null; org_unit_id: string;
  financial_entity_id: string; books: string;
  description: string; payee: string; invoice_ref: string | null; incurred_on: string; currency: string; amount_minor: string;
  fx_rate: string; amount_kes_minor: string; paid_by: string; status: string; requested_by: string; requested_by_name: string;
  requested_at: Date; decided_by: string | null; decided_by_name: string | null; decided_at: Date | null; decision_note: string | null;
  paid_by_user: string | null; paid_by_name: string | null; paid_at: Date | null; payment_method: string | null; payment_ref: string | null;
  cancelled_at: Date | null; journal_id: string | null; journal_number: string | null; posted_at: Date | null;
};

/** Welfare expenses the principal may see: education needs study view, health needs health view. */
export async function listExpenses(tx: Tx, p: Principal, o: {
  domain?: "education" | "health"; status?: string[]; id?: string; personId?: string; programmeId?: string; limit?: number;
}) {
  const edu = reach(p, "welfare.study.view");
  const health = reach(p, "welfare.health.view");
  return tx<ExpenseRow[]>`
    SELECT e.id, e.number, e.domain, e.category, e.person_id, pe.full_name AS person, e.programme_id, s.institution_name, s.country,
           e.scheme_id, ms.name AS scheme, e.org_unit_id, e.financial_entity_id, fe.name AS books, e.description, e.payee, e.invoice_ref, e.incurred_on::text, e.currency,
           e.amount_minor::text, e.fx_rate::text, e.amount_kes_minor::text, e.paid_by, e.status, e.requested_by,
           ru.display_name AS requested_by_name, e.requested_at, e.decided_by, du.display_name AS decided_by_name, e.decided_at,
           e.decision_note, e.paid_by_user, pu.display_name AS paid_by_name, e.paid_at, e.payment_method, e.payment_ref, e.cancelled_at,
           e.journal_id, jn.number AS journal_number, e.posted_at
      FROM welfare_expenses e
      LEFT JOIN journals jn ON jn.id = e.journal_id
      JOIN persons pe ON pe.id = e.person_id
      LEFT JOIN study_programmes s ON s.id = e.programme_id
      LEFT JOIN medical_schemes ms ON ms.id = e.scheme_id
      JOIN financial_entities fe ON fe.id = e.financial_entity_id
      LEFT JOIN users ru ON ru.id = e.requested_by
      LEFT JOIN users du ON du.id = e.decided_by
      LEFT JOIN users pu ON pu.id = e.paid_by_user
     WHERE ((e.domain = 'education' AND (${edu.all} OR e.org_unit_id = ANY(${edu.units}::uuid[]) OR e.financial_entity_id = ANY(${edu.entities}::uuid[])))
         OR (e.domain = 'health' AND (${health.all} OR e.org_unit_id = ANY(${health.units}::uuid[]) OR e.financial_entity_id = ANY(${health.entities}::uuid[]))))
       AND (${o.domain ?? null}::text IS NULL OR e.domain = ${o.domain ?? null}::text)
       AND (${o.status ?? null}::text[] IS NULL OR e.status = ANY(${o.status ?? null}::text[]))
       AND (${o.id ?? null}::uuid IS NULL OR e.id = ${o.id ?? null}::uuid)
       AND (${o.personId ?? null}::uuid IS NULL OR e.person_id = ${o.personId ?? null}::uuid)
       AND (${o.programmeId ?? null}::uuid IS NULL OR e.programme_id = ${o.programmeId ?? null}::uuid)
     ORDER BY e.incurred_on DESC, e.number DESC
     LIMIT ${o.limit ?? 200}`;
}

export async function expenseEvents(tx: Tx, expenseId: string) {
  return tx<{ from_status: string | null; to_status: string; note: string | null; by: string | null; at: Date }[]>`
    SELECT ev.from_status, ev.to_status, ev.note, u.display_name AS by, ev.occurred_at AS at
      FROM welfare_expense_events ev LEFT JOIN users u ON u.id = ev.actor_user_id
     WHERE ev.expense_id = ${expenseId} ORDER BY ev.occurred_at, ev.id`;
}

export type SchemeRow = {
  id: string; name: string; kind: string; provider: string; policy_no: string | null; inpatient_limit_minor: string | null;
  outpatient_limit_minor: string | null; annual_premium_minor: string | null; currency: string; valid_from: string; valid_to: string | null;
  notes: string | null; members: number; claimed_year_kes_minor: string;
};
export async function listSchemes(tx: Tx, o: { today: string; year: string }) {
  return tx<SchemeRow[]>`
    SELECT m.id, m.name, m.kind, m.provider, m.policy_no, m.inpatient_limit_minor::text, m.outpatient_limit_minor::text,
           m.annual_premium_minor::text, m.currency, m.valid_from::text, m.valid_to::text, m.notes,
           (SELECT count(*) FROM medical_cover c WHERE c.scheme_id = m.id AND c.valid_from <= ${o.today}::date
             AND (c.valid_to IS NULL OR c.valid_to > ${o.today}::date))::int AS members,
           coalesce((SELECT sum(e.amount_kes_minor) FROM welfare_expenses e WHERE e.scheme_id = m.id AND e.status IN ('paid','recorded')
             AND to_char(e.incurred_on, 'YYYY') = ${o.year}), 0)::text AS claimed_year_kes_minor
      FROM medical_schemes m ORDER BY (m.valid_to IS NULL OR m.valid_to > ${o.today}::date) DESC, m.name`;
}

export type CoverPerson = {
  person_id: string; name: string; title: string | null; category: string; group: "priest" | "seminarian";
  abroad: boolean; covers: { id: string; scheme: string; scheme_kind: string; member_no: string | null; valid_from: string }[];
};

/**
 * Who should be covered: active clergy of the Diocese and seminarians with an open study programme.
 * Each with their current cover; an empty list is a cover gap.
 */
export async function coverRegister(tx: Tx, today: string) {
  return tx<CoverPerson[]>`
    WITH people AS (
      SELECT pe.id, pe.full_name, pe.title, pe.category,
             CASE WHEN pe.category = 'clergy' THEN 'priest' ELSE 'seminarian' END AS grp,
             EXISTS (SELECT 1 FROM study_programmes s WHERE s.person_id = pe.id AND s.status IN ('planned','active','suspended') AND s.country <> 'KE') AS abroad
        FROM persons pe
       WHERE pe.status = 'active'
         AND (pe.category = 'clergy'
              OR EXISTS (SELECT 1 FROM study_programmes s WHERE s.person_id = pe.id AND s.student_type = 'seminarian'
                          AND s.status IN ('planned','active','suspended')))
    )
    SELECT x.id AS person_id, x.full_name AS name, x.title, x.category, x.grp AS group, x.abroad,
           coalesce((SELECT json_agg(json_build_object('id', c.id, 'scheme', m.name, 'scheme_kind', m.kind, 'member_no', c.member_no,
                                                       'valid_from', c.valid_from::text) ORDER BY m.name)
                       FROM medical_cover c JOIN medical_schemes m ON m.id = c.scheme_id
                      WHERE c.person_id = x.id AND c.valid_from <= ${today}::date AND (c.valid_to IS NULL OR c.valid_to > ${today}::date)), '[]') AS covers
      FROM people x ORDER BY x.grp, x.full_name`;
}

export async function coverHistory(tx: Tx, personId: string) {
  return tx<{ id: string; scheme: string; member_no: string | null; valid_from: string; valid_to: string | null; end_reason: string | null }[]>`
    SELECT c.id, m.name AS scheme, c.member_no, c.valid_from::text, c.valid_to::text, c.end_reason
      FROM medical_cover c JOIN medical_schemes m ON m.id = c.scheme_id WHERE c.person_id = ${personId} ORDER BY c.valid_from DESC`;
}

/** People who can be enrolled as students or covered (not deceased). */
export async function welfarePeople(tx: Tx) {
  return tx<{ id: string; name: string; category: string }[]>`
    SELECT id, concat_ws(' ', title, full_name) AS name, category FROM persons WHERE status = 'active'
     ORDER BY (category = 'clergy') DESC, full_name`;
}

/** The books a unit uses on a date (its financial entity), for paying its welfare expenses. */
export async function booksFor(tx: Tx, orgUnitId: string, onDate: string) {
  const [b] = await tx<{ id: string; name: string }[]>`
    SELECT fe.id, fe.name FROM org_unit_financial_entities l JOIN financial_entities fe ON fe.id = l.financial_entity_id
     WHERE l.org_unit_id = ${orgUnitId} AND l.valid_from <= ${onDate}::date AND (l.valid_to IS NULL OR l.valid_to > ${onDate}::date)
     ORDER BY l.valid_from DESC LIMIT 1`;
  return b ?? null;
}

/** The Diocese (root unit): the default answering unit for welfare. */
export async function rootUnit(tx: Tx) {
  const [u] = await tx<{ id: string; code: string; name: string }[]>`SELECT id, code, name FROM org_units WHERE kind = 'diocese' ORDER BY created_at LIMIT 1`;
  return u;
}
