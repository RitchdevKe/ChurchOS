import type { Tx } from "@/lib/db";
import { budgets } from "@/lib/expenditure";
import { can, scopeFor, type Principal } from "@/lib/rbac/authz";
import {
  collectionQueue, collectionRecords, collectionView, confirmed, dashboardBooks, dashboardUnitScope,
  expenseJournals, journalView, openRequests, outstationSubmissions, overviewDates, requestView, submittedJournals,
} from "@/lib/dashboard-overview";

export const kpiTabs = { financial: "financial-kpis", operational: "operational-kpis" } as const;
export type KpiGroup = keyof typeof kpiTabs;
type Metric = { title: string; permission: string; description: string; value: "amount" | "count" };

export const kpiMetrics = {
  collections: { title: "Confirmed collections this month", permission: collectionView, description: "Verified and posted batches", value: "amount" },
  "posted-collections": { title: "Posted collections this month", permission: collectionView, description: "Confirmed batches posted to Accounting", value: "amount" },
  expenses: { title: "Posted expenses this month", permission: journalView, description: "Net expense debits in posted journals", value: "amount" },
  requests: { title: "Open expense requests", permission: requestView, description: "Funds reserved by open requests", value: "amount" },
  "budget-balance": { title: "Available budget", permission: "finance.budget.view", description: "Approved budget balances in open accounting periods", value: "amount" },
  "journal-queue": { title: "Journals awaiting approval", permission: journalView, description: "Submitted journals awaiting an accounting decision", value: "count" },
  "collection-queue": { title: "Collections awaiting action", permission: collectionView, description: "Batches submitted for verification or returned for correction", value: "count" },
  "submission-gaps": { title: "Outstations without a submission", permission: collectionView, description: "Active outstations without a submitted batch this week", value: "count" },
  "completed-trips": { title: "Trips completed this month", permission: "fleet.trip.view", description: "Trips with a recorded return this month", value: "count" },
  "active-vehicles": { title: "Vehicles in use", permission: "fleet.vehicle.view", description: "Vehicles marked in use in the fleet register", value: "count" },
  "active-properties": { title: "Properties in use", permission: "assets.register.view", description: "Properties marked in use in the asset register", value: "count" },
  "operational-institutions": { title: "Operational institutions", permission: "assets.register.view", description: "Operational schools, health facilities and other institutions", value: "count" },
} satisfies Record<string, Metric>;

export type KpiKey = keyof typeof kpiMetrics;
export const kpiGroups = {
  financial: ["collections", "posted-collections", "expenses", "requests", "budget-balance", "journal-queue"],
  operational: ["collection-queue", "submission-gaps", "completed-trips", "active-vehicles", "active-properties", "operational-institutions"],
} satisfies Record<KpiGroup, KpiKey[]>;

export function isKpi(key: string): key is KpiKey {
  return Object.hasOwn(kpiMetrics, key);
}

/** One record set for the card total and its drill-down. Module scope intersects Dashboard scope. */
export function kpiRecords(tx: Tx, p: Principal, key: KpiKey, today: string, timezone: string, status?: string | null) {
  const { month, week } = overviewDates(today);
  const units = dashboardUnitScope(p, kpiMetrics[key].permission);
  switch (key) {
    case "collections": case "posted-collections": case "collection-queue": {
      const queue = key === "collection-queue";
      const statuses = queue ? status ? [status] : collectionQueue : key === "posted-collections" ? ["posted"] : confirmed;
      return tx`SELECT id, label, unit, day, owner, status AS detail, amount, '/finance/collections/' || id AS href
        FROM (${collectionRecords(tx, p, today, queue ? null : month, statuses)}) b`;
    }
    case "expenses":
      return tx`SELECT id, label, unit, day, owner, memo AS detail, amount, '/accounting/journals/' || id AS href
        FROM (${expenseJournals(tx, p, today, month)}) j`;
    case "requests":
      return tx`SELECT id, label, unit, (submitted AT TIME ZONE ${timezone})::date AS day,
          owner, 'Funds reserved' AS detail, amount, '/expenditure/requests#request-' || id AS href
        FROM (${openRequests(tx, p)}) r`;
    case "budget-balance":
      return tx`SELECT b.id, b.fund AS label, b.entity AS unit, NULL::date AS day, b.owner,
          b.period || ' · ' || b.account AS detail,
          b.limit_minor::numeric - b.actual_minor::numeric - b.reserved_minor::numeric AS amount,
          '/finance/budgets?fe=' || b.financial_entity_id || '#budget-' || b.id AS href
        FROM (${budgets(tx)}) b
        WHERE b.approver IS NOT NULL AND b.period_status = 'open' AND b.account_active
          AND b.financial_entity_id IN (${dashboardBooks(tx, p, kpiMetrics[key].permission)})`;
    case "journal-queue":
      return tx`SELECT id, label, unit, day, owner, 'Submitted' AS detail, NULL::bigint AS amount,
          '/accounting/journals/' || id AS href FROM (${submittedJournals(tx, p)}) j`;
    case "submission-gaps": {
      const scope = scopeFor(p, "registration.registry.view");
      const registry = scope === "all" ? null : [...scope];
      return tx`SELECT s.unit_id AS id, s.unit AS label, s.unit, NULL::date AS day, owner.name AS owner,
          'No submission' AS detail, NULL::bigint AS amount, '/registration/registry/' || r.id AS href
        FROM (${outstationSubmissions(tx, p, today, week)}) s
        LEFT JOIN registrations r ON r.kind = 'org_unit' AND r.record_id = s.unit_id
          AND (${registry}::uuid[] IS NULL OR r.owner_org_unit_id = ANY(${registry}::uuid[]))
        LEFT JOIN org_units owner ON owner.id = r.owner_org_unit_id
        WHERE s.id IS NULL`;
    }
    case "completed-trips":
      return tx`SELECT t.id, t.number AS label, o.name AS unit, (t.ended_at AT TIME ZONE ${timezone})::date AS day,
          u.display_name AS owner, t.destination AS detail, NULL::bigint AS amount, '/fleet/trips/' || t.id AS href
        FROM trips t JOIN org_units o ON o.id = t.org_unit_id LEFT JOIN users u ON u.id = t.requested_by
        WHERE t.status = 'completed' AND (${units}::uuid[] IS NULL OR t.org_unit_id = ANY(${units}::uuid[]))
          AND t.ended_at >= (${month}::date::timestamp AT TIME ZONE ${timezone})
          AND t.ended_at < ((${today}::date + 1)::timestamp AT TIME ZONE ${timezone})`;
    case "active-vehicles":
      return tx`SELECT v.id, v.registration_no AS label, o.name AS unit, NULL::date AS day, le.name AS owner,
          concat_ws(' ', v.make, v.model) AS detail, NULL::bigint AS amount, '/fleet/vehicles/' || v.id AS href
        FROM vehicles v
        LEFT JOIN LATERAL (SELECT c.org_unit_id FROM vehicle_custodians c
          WHERE c.vehicle_id = v.id AND c.valid_from <= ${today}::date AND (c.valid_to IS NULL OR c.valid_to > ${today}::date)
          ORDER BY c.valid_from DESC LIMIT 1) c ON true
        LEFT JOIN org_units o ON o.id = c.org_unit_id LEFT JOIN legal_entities le ON le.id = v.legal_owner_id
        WHERE v.status = 'active' AND (${units}::uuid[] IS NULL OR c.org_unit_id = ANY(${units}::uuid[]))`;
    case "active-properties":
      return tx`SELECT pr.id, pr.name AS label, o.name AS unit, NULL::date AS day, le.name AS owner,
          pr.code AS detail, NULL::bigint AS amount, '/assets/properties/' || pr.id AS href
        FROM properties pr JOIN org_units o ON o.id = pr.custodian_org_unit_id
        LEFT JOIN legal_entities le ON le.id = pr.legal_owner_id
        WHERE pr.status = 'active' AND (${units}::uuid[] IS NULL OR pr.custodian_org_unit_id = ANY(${units}::uuid[]))`;
    case "operational-institutions":
      return tx`SELECT i.id, i.name AS label, o.name AS unit, NULL::date AS day, coalesce(le.name, i.owner_name) AS owner,
          initcap(i.kind) AS detail, NULL::bigint AS amount,
          '/assets/' || (CASE i.kind WHEN 'school' THEN 'schools' WHEN 'health' THEN 'health' ELSE 'institutions' END) || '/' || i.id AS href
        FROM institutions i JOIN org_units o ON o.id = i.reporting_org_unit_id
        LEFT JOIN legal_entities le ON le.id = i.owner_legal_entity_id
        WHERE i.status = 'operational' AND (${units}::uuid[] IS NULL OR i.reporting_org_unit_id = ANY(${units}::uuid[]))`;
  }
}

export async function kpiTotals(tx: Tx, p: Principal, group: KpiGroup, today: string, timezone: string) {
  const keys: KpiKey[] = kpiGroups[group];
  return Promise.all(keys.filter((key) => can(p, kpiMetrics[key].permission)).map(async (key) => {
    const [total] = await tx<{ count: number; amount: string }[]>`
      SELECT count(*)::int AS count, coalesce(sum(amount), 0)::text AS amount
        FROM (${kpiRecords(tx, p, key, today, timezone)}) records`;
    return { key, ...total };
  }));
}
