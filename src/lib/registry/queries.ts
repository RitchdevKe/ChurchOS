import type { Tx } from "@/lib/db";
import { can, scopeFor, type Principal } from "@/lib/rbac/authz";
import { PARTY_USES, typedNames } from "@/lib/registration-registers";
import { KINDS, KIND_ORDER, TABLE_TRACE, linksTo, type Kind } from "./catalog";

export type RegistrationRow = {
  id: string; kind: Kind; record_id: string; number: string; status: string;
  owner_org_unit_id: string; owner: string; owner_kind: string;
  steward_user_id: string | null; steward: string | null; steward_status: string | null;
  registered_at: Date; registered_by_name: string | null;
  /** null when the viewer may not see this kind of record (e.g. people). */
  name: string | null;
};

const ident = (s: string) => {
  if (!/^[a-z_]+$/.test(s)) throw new Error(`Bad identifier ${s}`);
  return `"${s}"`;
};

const NAME_CASE = `CASE r.kind ${KIND_ORDER.map((k) =>
  `WHEN '${k}' THEN (SELECT ${KINDS[k].nameSql} FROM ${ident(KINDS[k].table)} x WHERE x.id = r.record_id)`).join(" ")} END`;

/** Can the principal see registrations owned by this unit? */
export function registryScope(p: Principal) {
  return scopeFor(p, "registration.registry.view");
}

export function canSeeRecord(p: Principal, kind: Kind, ownerUnitId: string) {
  return can(p, KINDS[kind].viewPermission, { orgUnitId: ownerUnitId });
}

export async function browseRegistrations(tx: Tx, p: Principal, f: {
  kind?: Kind; q?: string; ownerId: string | null; offset: number; limit: number;
}) {
  const scope = registryScope(p);
  const ids = scope === "all" ? null : [...scope];
  const allKinds: Kind[] = [];
  const kindUnits: Record<string, string[]> = {};
  for (const kind of KIND_ORDER) {
    const allowed = scopeFor(p, KINDS[kind].viewPermission);
    if (allowed === "all") allKinds.push(kind);
    else kindUnits[kind] = [...allowed];
  }
  const search = f.q?.trim() ?? "";
  const [result] = await tx<{
    total: number; rows: (Omit<RegistrationRow, "registered_at"> & { registered_at: string })[];
    units: { id: string; name: string }[];
  }[]>`
    WITH scoped AS (
      SELECT r.id, r.kind, r.record_id, r.number, r.status, r.owner_org_unit_id, o.name AS owner, o.kind AS owner_kind,
             r.steward_user_id, su.display_name AS steward, su.status AS steward_status,
             r.registered_at, rb.display_name AS registered_by_name,
             CASE WHEN r.kind = ANY(${allKinds}::text[])
                OR (${tx.json(kindUnits)}::jsonb -> r.kind) ? r.owner_org_unit_id::text
                  THEN ${tx.unsafe(NAME_CASE)} END AS name
        FROM registrations r JOIN org_units o ON o.id = r.owner_org_unit_id
        LEFT JOIN users su ON su.id = r.steward_user_id LEFT JOIN users rb ON rb.id = r.registered_by
       WHERE (${ids}::uuid[] IS NULL OR r.owner_org_unit_id = ANY(${ids}::uuid[]))
    ), matched AS (
      SELECT * FROM scoped WHERE (${f.kind ?? null}::text IS NULL OR kind = ${f.kind ?? null})
        AND (${f.ownerId}::uuid IS NULL OR owner_org_unit_id = ${f.ownerId})
        AND (${search} = '' OR strpos(lower(number), lower(${search})) > 0
          OR strpos(lower(coalesce(name, '')), lower(${search})) > 0 OR strpos(lower(owner), lower(${search})) > 0)
    ), page_rows AS (
      SELECT * FROM matched ORDER BY registered_at DESC, number LIMIT ${f.limit} OFFSET ${f.offset}
    ), owners AS (
      SELECT DISTINCT owner_org_unit_id AS id, owner AS name FROM scoped
    )
    SELECT (SELECT count(*)::int FROM matched) AS total,
           coalesce((SELECT jsonb_agg(page_rows ORDER BY registered_at DESC, number) FROM page_rows), '[]'::jsonb) AS rows,
           coalesce((SELECT jsonb_agg(owners ORDER BY name, id) FROM owners), '[]'::jsonb) AS units`;
  return result;
}

export async function listRegistrations(tx: Tx, p: Principal, f: { kind?: Kind | null; q?: string | null; ownerId?: string | null; id?: string; limit?: number } = {}) {
  const scope = registryScope(p);
  if (scope !== "all" && scope.size === 0) return [];
  const ids = scope === "all" ? null : [...scope];
  const rows = await tx.unsafe<(Omit<RegistrationRow, "name"> & { raw_name: string | null })[]>(`
    SELECT r.id, r.kind, r.record_id, r.number, r.status, r.owner_org_unit_id, o.name AS owner, o.kind AS owner_kind,
           r.steward_user_id, su.display_name AS steward, su.status AS steward_status,
           r.registered_at, rb.display_name AS registered_by_name, ${NAME_CASE} AS raw_name
      FROM registrations r
      JOIN org_units o ON o.id = r.owner_org_unit_id
      LEFT JOIN users su ON su.id = r.steward_user_id
      LEFT JOIN users rb ON rb.id = r.registered_by
     WHERE ($1::uuid[] IS NULL OR r.owner_org_unit_id = ANY($1::uuid[]))
       AND ($2::text IS NULL OR r.kind = $2)
       AND ($3::uuid IS NULL OR r.owner_org_unit_id = $3)
       AND ($4::uuid IS NULL OR r.id = $4)
     ORDER BY r.registered_at DESC, r.number
     LIMIT ${Math.min(f.limit ?? 500, 2000)}`,
    [ids as never, (f.kind ?? null) as never, (f.ownerId ?? null) as never, (f.id ?? null) as never]);
  const q = f.q?.trim().toLowerCase();
  return rows
    .map(({ raw_name, ...r }) => ({ ...r, name: canSeeRecord(p, r.kind, r.owner_org_unit_id) ? raw_name : null }) as RegistrationRow)
    .filter((r) => !q || r.number.toLowerCase().includes(q) || (r.name ?? "").toLowerCase().includes(q) || r.owner.toLowerCase().includes(q));
}

/** The registration of a given master record (if the viewer may see it). */
export async function registrationOf(tx: Tx, p: Principal, kind: Kind, recordId: string) {
  const [r] = await tx<{ id: string }[]>`SELECT id FROM registrations WHERE kind = ${kind} AND record_id = ${recordId}`;
  if (!r) return null;
  const [row] = await listRegistrations(tx, p, { id: r.id });
  return row ?? null;
}

export async function registrationEvents(tx: Tx, registrationId: string) {
  return tx<{ event: string; at: Date; by: string | null; reason: string | null; from_owner: string | null; to_owner: string | null;
    from_steward: string | null; to_steward: string | null }[]>`
    SELECT e.event, e.at, u.display_name AS by, e.reason, fo.name AS from_owner, t.name AS to_owner,
           fs.display_name AS from_steward, ts.display_name AS to_steward
      FROM registration_events e
      LEFT JOIN users u ON u.id = e.by_user_id
      LEFT JOIN org_units fo ON fo.id = e.from_owner_id LEFT JOIN org_units t ON t.id = e.to_owner_id
      LEFT JOIN users fs ON fs.id = e.from_steward_id LEFT JOIN users ts ON ts.id = e.to_steward_id
     WHERE e.registration_id = ${registrationId} ORDER BY e.id`;
}

export type ChangeRow = { id: string; table_name: string; record_id: string | null; op: "I" | "U" | "D"; changed_at: Date;
  changed_by: string | null; by: string | null; changes: Record<string, unknown> };

/** The database's change log for one record. */
export async function recordChanges(tx: Tx, table: string, recordId: string, limit = 100) {
  return tx<ChangeRow[]>`
    SELECT c.id::text, c.table_name, c.record_id, c.op, c.changed_at, c.changed_by, u.display_name AS by, c.changes
      FROM record_changes c LEFT JOIN users u ON u.id = c.changed_by
     WHERE c.table_name = ${table} AND c.record_id = ${recordId}
     ORDER BY c.id DESC LIMIT ${limit}`;
}

/** Recent changes across the diocese (tenant-wide viewers only). */
export async function recentChanges(tx: Tx, f: { table?: string | null; userId?: string | null; limit?: number } = {}) {
  return tx<ChangeRow[]>`
    SELECT c.id::text, c.table_name, c.record_id, c.op, c.changed_at, c.changed_by, u.display_name AS by, c.changes
      FROM record_changes c LEFT JOIN users u ON u.id = c.changed_by
     WHERE (${f.table ?? null}::text IS NULL OR c.table_name = ${f.table ?? null})
       AND (${f.userId ?? null}::uuid IS NULL OR c.changed_by = ${f.userId ?? null})
     ORDER BY c.id DESC LIMIT ${Math.min(f.limit ?? 100, 500)}`;
}

/** Entries in the audit trail about one record. */
export async function auditFor(tx: Tx, recordId: string, limit = 50) {
  return tx<{ occurred_at: Date; action: string; outcome: string; by: string | null }[]>`
    SELECT a.occurred_at, a.action, a.outcome, u.display_name AS by
      FROM audit_events a LEFT JOIN users u ON u.id = a.actor_user_id
     WHERE a.entity_id = ${recordId} ORDER BY a.id DESC LIMIT ${limit}`;
}

/** How many records of each kind refer to this registered record. */
export async function linkCounts(tx: Tx, kind: Kind, recordId: string) {
  const links = linksTo(kind);
  if (!links.length) return [];
  const sql = links.map((l, i) =>
    `SELECT ${i} AS i, count(*)::int AS n FROM ${ident(l.table)} WHERE ${ident(l.column)} = ${l.byRegistration ? "(SELECT id FROM registrations WHERE kind = $2 AND record_id = $1)" : "$1"}`).join(" UNION ALL ");
  const rows = await tx.unsafe<{ i: number; n: number }[]>(sql, links.some((l) => l.byRegistration) ? [recordId, kind] : [recordId]);
  return rows.map((r) => ({ ...links[r.i], n: r.n })).filter((r) => r.n > 0);
}

export type HealthCheck = { key: string; label: string; detail: string; count: number; rows?: string[] };

/** Checks that every record is registered, owned, stewarded and logged. Zero everywhere is healthy. */
export async function registryHealth(tx: Tx): Promise<HealthCheck[]> {
  const unregistered = await tx.unsafe<{ kind: Kind; n: number }[]>(KIND_ORDER.map((k) =>
    `SELECT '${k}' AS kind, count(*)::int AS n FROM ${ident(KINDS[k].table)} x
      WHERE NOT EXISTS (SELECT 1 FROM registrations r WHERE r.kind = '${k}' AND r.record_id = x.id)`).join(" UNION ALL "));
  const [noSteward] = await tx<{ n: number }[]>`SELECT count(*)::int AS n FROM registrations WHERE status = 'active' AND steward_user_id IS NULL`;
  const inactiveSteward = await tx<{ number: string; steward: string }[]>`
    SELECT r.number, u.display_name AS steward FROM registrations r JOIN users u ON u.id = r.steward_user_id
     WHERE r.status = 'active' AND u.status <> 'active' ORDER BY r.number`;
  const closedOwner = await tx<{ number: string; owner: string }[]>`
    SELECT r.number, o.name AS owner FROM registrations r JOIN org_units o ON o.id = r.owner_org_unit_id
     WHERE r.status = 'active' AND o.status <> 'active' ORDER BY r.number`;
  const tables = await tx<{ table_name: string; logged: boolean }[]>`
    SELECT c.table_name,
           EXISTS (SELECT 1 FROM pg_trigger g WHERE g.tgrelid = format('public.%I', c.table_name)::regclass AND g.tgname = 'zz_record_change') AS logged
      FROM information_schema.columns c JOIN information_schema.tables t USING (table_schema, table_name)
     WHERE c.table_schema = 'public' AND c.column_name = 'tenant_id' AND t.table_type = 'BASE TABLE'
     ORDER BY 1`;
  const skipped = (await tx<{ s: string[] }[]>`SELECT change_log_skipped() AS s`)[0].s;
  const unlogged = tables.filter((t) => !t.logged && !skipped.includes(t.table_name)).map((t) => t.table_name);
  const untraced = tables.filter((t) => !TABLE_TRACE[t.table_name]).map((t) => t.table_name);
  const typed = await typedNames(tx);
  const missing = unregistered.filter((u) => u.n > 0);
  return [
    { key: "unregistered", label: "Master records without a registration", count: missing.reduce((a, b) => a + b.n, 0),
      detail: "The database registers every new master record when it is saved, so this should stay at zero.",
      rows: missing.map((m) => `${KINDS[m.kind].label}: ${m.n}`) },
    { key: "no_steward", label: "Registrations without a named steward", count: noSteward.n,
      detail: "Nobody holds the head role for the owning unit (or any unit above it). Assign a steward on the record." },
    { key: "inactive_steward", label: "Stewards whose account is no longer active", count: inactiveSteward.length,
      detail: "Hand these records to an active steward.", rows: inactiveSteward.map((r) => `${r.number} (${r.steward})`) },
    { key: "closed_owner", label: "Records owned by a suspended or closed unit", count: closedOwner.length,
      detail: "Move these to the unit that now answers for them.", rows: closedOwner.map((r) => `${r.number} (${r.owner})`) },
    { key: "typed_names", label: "Records naming an organisation that is not linked", count: typed.reduce((a, x) => a + x.n, 0),
      detail: "New records must choose a registered organisation. These are older ones, typed before that rule.",
      rows: Object.entries(PARTY_USES).flatMap(([use, d]) => { const n = typed.filter((x) => x.use === use).reduce((a, x) => a + x.n, 0); return n ? [`${d.label}: ${n}`] : []; }) },
    { key: "unlogged", label: "Tables without the change log", count: unlogged.length,
      detail: "Every business table is logged by the database. The migrator attaches the log to new tables.", rows: unlogged },
    { key: "untraced", label: "Tables without a declared trace to Registration", count: untraced.length,
      detail: "Every table must say how its rows tie back to registered records.", rows: untraced },
  ];
}
