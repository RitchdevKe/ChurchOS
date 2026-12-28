import Link from "next/link";
import { requireContext } from "@/lib/auth/session";
import { withTenant } from "@/lib/db";
import { can, scopeFor } from "@/lib/rbac/authz";
import { KINDS, tableLabel, type Kind } from "@/lib/registry/catalog";
import { browseRegistrations, recentChanges, registryHealth, registryScope } from "@/lib/registry/queries";
import { Badge, Card, NoAccess, Table, Td, btnMint, btnPrimary, fmtDate, fmtDateTime, inputCls, labelCls } from "@/components/ui";
import { TypedNames, loadTypedNames } from "./TypedNames";
import { ChangeSummary } from "./ChangeSummary";

const isKind = (k?: string): k is Kind => typeof k === "string" && Object.hasOwn(KINDS, k);
const base = "/registration/registry";
const pageSize = 25;
const groups: { label: string; kinds: Kind[] }[] = [
  { label: "Organisation and people", kinds: ["org_unit", "association", "person", "user"] },
  { label: "Finance and ownership", kinds: ["financial_entity", "fund", "legal_entity"] },
  { label: "Assets and fleet", kinds: ["property", "institution", "vehicle", "driver"] },
];

export async function RecordsSection({ kind, q, owner, page }: { kind?: string; q?: string; owner?: string; page?: string }) {
  const ctx = await requireContext();
  const p = ctx.principal;
  const scope = registryScope(p);
  if (scope !== "all" && scope.size === 0) return <NoAccess />;
  const ownerId = typeof owner === "string" && /^[0-9a-f-]{36}$/i.test(owner) ? owner : null;
  const search = typeof q === "string" ? q.trim().slice(0, 160) : "";
  const recordKind = isKind(kind) ? kind : undefined;
  const currentPage = typeof page === "string" && /^[1-9]\d{0,5}$/.test(page) ? Number(page) : 1;
  const offset = (currentPage - 1) * pageSize;
  const { rows, units, total } = await withTenant({ tenantId: ctx.tenant.id, userId: ctx.user.id }, (tx) =>
    browseRegistrations(tx, p, { ownerId, q: search, kind: recordKind, offset, limit: pageSize }));
  const pageUrl = (n: number) => {
    const params = new URLSearchParams({ tab: "records" });
    if (search) params.set("q", search);
    if (recordKind) params.set("kind", recordKind);
    if (ownerId) params.set("owner", ownerId);
    if (n !== 1) params.set("page", String(n));
    return `${base}?${params}`;
  };

  return (
    <Card title="Find a record">
        <form key={JSON.stringify([search, recordKind, ownerId])}
          className="mb-5 grid items-end gap-3 sm:grid-cols-2 xl:grid-cols-[minmax(12rem,1.3fr)_minmax(10rem,1fr)_minmax(10rem,1fr)_auto]" action={base}>
          <input type="hidden" name="tab" value="records" />
          <div><label className={labelCls} htmlFor="rg-q">Search</label>
            <input id="rg-q" type="search" name="q" maxLength={160} defaultValue={search} placeholder="Record name, number or unit" className={inputCls} /></div>
          <div><label className={labelCls} htmlFor="rg-kind">Record type</label>
            <select id="rg-kind" name="kind" defaultValue={recordKind ?? ""} className={inputCls}>
              <option value="">All types</option>
              {groups.map((group) => <optgroup key={group.label} label={group.label}>
                {group.kinds.map((key) => <option key={key} value={key}>{KINDS[key].label}</option>)}
              </optgroup>)}
            </select></div>
          <div><label className={labelCls} htmlFor="rg-owner">Owning unit</label>
            <select id="rg-owner" name="owner" defaultValue={ownerId ?? ""} className={inputCls}>
              <option value="">All units</option>
              {units.map(({ id, name }) => <option key={id} value={id}>{name}</option>)}
            </select></div>
          <div className="flex items-center gap-3"><button className={btnPrimary}>Filter</button>
            {(search || recordKind || ownerId) && <Link href={base} className="text-sm font-bold text-ocean underline">Clear</Link>}</div>
        </form>
        <div className="mb-3 flex items-baseline justify-between gap-3 border-t border-ice-200 pt-4">
          <h3 className="font-extrabold text-ocean">Registered records</h3>
          <span className="shrink-0 text-xs text-ink/70">{total.toLocaleString("en-KE")} {total === 1 ? "record" : "records"}</span>
        </div>
        <Table head={["Record", "Owning unit", "Steward", "Registered"]} empty={offset ? "There are no records on this page." : "No registered records match these filters."}>
          {rows.map((r) => (
            <tr key={r.id}>
              <Td>
                <Link href={`${base}/${r.id}`} className="font-bold text-ocean underline decoration-ocean/30 underline-offset-2 hover:decoration-ocean">
                  {r.name ?? "Restricted record"}
                </Link>
                <div className="mt-1 text-xs text-ink/70"><span className="font-mono">{r.number}</span> · {KINDS[r.kind].label}
                  {r.status !== "active" && " · Archived"}</div>
              </Td>
              <Td>{r.owner}</Td>
              <Td>{r.steward ? <>{r.steward}{r.steward_status !== "active" && <> <Badge tone="amber">Inactive</Badge></>}</> : <Badge tone="amber">Unassigned</Badge>}</Td>
              <Td className="text-xs">{fmtDate(r.registered_at, ctx.tenant.timezone)}<div className="text-ink/60">{r.registered_by_name ?? "system"}</div></Td>
            </tr>
          ))}
        </Table>
        {(currentPage > 1 || offset + pageSize < total) && <nav aria-label="Registry pages" className="mt-4 flex flex-wrap items-center justify-between gap-3">
          <p className="text-xs text-ink/70">{rows.length ? `${offset + 1}–${offset + rows.length} of ${total}` : "No records on this page"}</p>
          <div className="flex gap-2">
            {currentPage > 1 && <Link href={pageUrl(currentPage - 1)} className={btnMint}>Previous</Link>}
            {offset + pageSize < total && <Link href={pageUrl(currentPage + 1)} className={btnMint}>Next</Link>}
          </div>
        </nav>}
    </Card>
  );
}

/** Tables whose change details reveal personal data or access: shown only to those who may see people. */
const PERSONAL = new Set(["persons", "users", "drivers", "driver_licences", "appointments", "council_members", "vehicle_custodians"]);

export async function ChangesSection({ table, user }: { table?: string; user?: string }) {
  const ctx = await requireContext();
  const p = ctx.principal;
  if (registryScope(p) !== "all" && !can(p, "settings.audit.view")) {
    return <Card><p className="text-sm text-ink/70">The diocese-wide change log is for diocesan oversight roles. Each record&apos;s own history is on its registry page.</p></Card>;
  }
  const seePeople = scopeFor(p, "registration.person.view") === "all";
  const userId = typeof user === "string" && /^[0-9a-f-]{36}$/i.test(user) ? user : null;
  const tableName = typeof table === "string" ? table : null;
  const { rows, tables, users } = await withTenant({ tenantId: ctx.tenant.id, userId: ctx.user.id }, async (tx) => {
    const rows = await recentChanges(tx, { table: tableName || null, userId, limit: 200 });
    const tables = await tx<{ table_name: string }[]>`SELECT DISTINCT table_name FROM record_changes ORDER BY 1`;
    const users = await tx<{ id: string; display_name: string }[]>`
      SELECT id, display_name FROM users WHERE id IN (SELECT DISTINCT changed_by FROM record_changes WHERE changed_by IS NOT NULL) ORDER BY 2`;
    return { rows, tables, users };
  });
  return (
      <Card title="Recent changes">
        <form key={JSON.stringify([tableName, userId])} className="mb-4 grid gap-3 sm:grid-cols-[1fr_1fr_auto]" action={base}>
          <input type="hidden" name="tab" value="changes" />
          <div><label className={labelCls} htmlFor="ch-table">Records</label>
            <select id="ch-table" name="table" defaultValue={tableName ?? ""} className={inputCls}>
              <option value="">All</option>
              {tables.map((t) => <option key={t.table_name} value={t.table_name}>{tableLabel(t.table_name)}</option>)}
            </select></div>
          <div><label className={labelCls} htmlFor="ch-user">Changed by</label>
            <select id="ch-user" name="user" defaultValue={userId ?? ""} className={inputCls}>
              <option value="">Anyone</option>
              {users.map((u) => <option key={u.id} value={u.id}>{u.display_name}</option>)}
            </select></div>
          <div className="flex items-end gap-3"><button className={btnPrimary}>Filter</button>
            {(tableName || userId) && <Link href={`${base}?tab=changes`} className="self-center text-sm font-bold text-ocean underline">Clear</Link>}</div>
        </form>
        <Table head={["When", "Who", "Records", "Change"]} empty="No changes recorded yet.">
          {rows.map((c) => (
            <tr key={c.id}>
              <Td className="whitespace-nowrap text-xs">{fmtDateTime(c.changed_at, ctx.tenant.timezone)}</Td>
              <Td className="text-xs">{c.by ?? <span className="text-ink/50">system / migration</span>}</Td>
              <Td className="text-xs">{tableLabel(c.table_name)}<div className="font-mono text-[10px] text-ink/50">{c.record_id?.slice(0, 8)}</div></Td>
              <Td>{PERSONAL.has(c.table_name) && !seePeople
                ? <span className="text-xs italic text-ink/50">{c.op === "I" ? "Added" : c.op === "D" ? "Removed" : "Changed"} (personal details hidden)</span>
                : <ChangeSummary change={c} />}</Td>
            </tr>
          ))}
        </Table>
      </Card>
  );
}

export async function HealthSection() {
  const ctx = await requireContext();
  if (registryScope(ctx.principal) !== "all") {
    return <Card><p className="text-sm text-ink/70">The traceability checks cover the whole diocese, so they are for diocesan oversight roles.</p></Card>;
  }
  const { checks, typed } = await withTenant({ tenantId: ctx.tenant.id, userId: ctx.user.id }, async (tx) =>
    ({ checks: await registryHealth(tx), typed: await loadTypedNames(tx, ctx) }));
  const bad = checks.filter((c) => c.count > 0).length;
  return (
    <>
      <div className={`mb-5 rounded-2xl border-2 px-5 py-4 text-sm font-bold ${bad ? "border-amber-400 bg-amber-50 text-amber-900" : "border-mint bg-mint/10 text-ocean"}`}>
        {bad ? `${bad} of ${checks.length} checks need attention.` : `All ${checks.length} checks pass.`}
      </div>
      <TypedNames {...typed} />
      <div className="grid gap-4 lg:grid-cols-2">
        {[...checks].sort((a, b) => Number(b.count > 0) - Number(a.count > 0)).map((c) => (
          <Card key={c.key} title={c.label} actions={<Badge tone={c.count ? "amber" : "mint"}>{c.count ? c.count : "OK"}</Badge>}>
            <p className="text-sm text-ink/70">{c.detail}</p>
            {c.count > 0 && c.rows && c.rows.length > 0 && (
              <ul className="mt-2 list-disc pl-5 text-xs text-ink/80">{c.rows.slice(0, 20).map((r) => <li key={r}>{r}</li>)}</ul>
            )}
          </Card>
        ))}
      </div>
    </>
  );
}
