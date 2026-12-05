import Link from "next/link";
import { requireContext } from "@/lib/auth/session";
import { withTenant } from "@/lib/db";
import { can, scopeFor } from "@/lib/rbac/authz";
import { KINDS, KIND_ORDER, tableLabel, type Kind } from "@/lib/registry/catalog";
import { listRegistrations, recentChanges, registryHealth, registryScope } from "@/lib/registry/queries";
import { Badge, Card, NoAccess, SectionIntro, Table, Td, btnPrimary, fmtDate, fmtDateTime, inputCls, labelCls } from "@/components/ui";
import { ChangeSummary } from "./ChangeSummary";

const isKind = (k?: string): k is Kind => !!k && k in KINDS;

export async function RecordsSection({ kind, q, owner }: { kind?: string; q?: string; owner?: string }) {
  const ctx = await requireContext();
  const p = ctx.principal;
  const scope = registryScope(p);
  if (scope !== "all" && scope.size === 0) return <NoAccess />;
  const ownerId = owner && /^[0-9a-f-]{36}$/i.test(owner) ? owner : null;
  const { rows, units, counts } = await withTenant({ tenantId: ctx.tenant.id, userId: ctx.user.id }, async (tx) => {
    const all = await listRegistrations(tx, p, { ownerId, q, limit: 2000 });
    const units = [...new Map(all.map((r) => [r.owner_org_unit_id, r.owner])).entries()].sort((a, b) => a[1].localeCompare(b[1]));
    const counts = new Map<string, number>();
    for (const r of all) counts.set(r.kind, (counts.get(r.kind) ?? 0) + 1);
    return { rows: all.filter((r) => !isKind(kind) || r.kind === kind), units, counts };
  });

  return (
    <>
      <SectionIntro text="Everything registered once in Registration: units, people, logins, legal owners, books, funds, vehicles, properties, institutions and drivers. Each has a registration number, an owning unit that answers for it, and a named steward. Every trip, collection, journal and fuel entry points back to these records." />
      <div className="mb-4 flex flex-wrap gap-2">
        <Link href={`/registration/registry?tab=records${ownerId ? `&owner=${ownerId}` : ""}`}
          className={`rounded-full px-3 py-1 text-xs font-bold ${!isKind(kind) ? "bg-ocean text-white" : "bg-ice text-ocean"}`}>
          All <span className="opacity-70">{[...counts.values()].reduce((a, b) => a + b, 0)}</span>
        </Link>
        {KIND_ORDER.filter((k) => counts.get(k)).map((k) => (
          <Link key={k} href={`/registration/registry?tab=records&kind=${k}${ownerId ? `&owner=${ownerId}` : ""}`}
            className={`rounded-full px-3 py-1 text-xs font-bold ${kind === k ? "bg-ocean text-white" : "bg-ice text-ocean"}`}>
            {KINDS[k].label} <span className="opacity-70">{counts.get(k)}</span>
          </Link>
        ))}
      </div>
      <Card>
        <form className="mb-4 grid gap-3 sm:grid-cols-[1fr_16rem_auto]" action="/registration/registry">
          <input type="hidden" name="tab" value="records" />
          {isKind(kind) && <input type="hidden" name="kind" value={kind} />}
          <div><label className={labelCls} htmlFor="rg-q">Search</label>
            <input id="rg-q" name="q" defaultValue={q ?? ""} placeholder="Number, name or unit" className={inputCls} /></div>
          <div><label className={labelCls} htmlFor="rg-owner">Owning unit</label>
            <select id="rg-owner" name="owner" defaultValue={ownerId ?? ""} className={inputCls}>
              <option value="">Any</option>
              {units.map(([id, name]) => <option key={id} value={id}>{name}</option>)}
            </select></div>
          <div className="flex items-end"><button className={btnPrimary}>Filter</button></div>
        </form>
        <Table head={["Number", "Record", "Owning unit", "Steward", "Registered"]} empty="Nothing registered matches.">
          {rows.slice(0, 500).map((r) => (
            <tr key={r.id}>
              <Td><Link href={`/registration/registry/${r.id}`} className="font-mono text-xs font-bold text-ocean underline">{r.number}</Link></Td>
              <Td>
                <span className="font-semibold">{r.name ?? <span className="italic text-ink/50">Restricted</span>}</span>
                <div className="text-xs text-ink/60">{KINDS[r.kind].label}{r.status !== "active" && " · archived"}</div>
              </Td>
              <Td>{r.owner}</Td>
              <Td>{r.steward ? <>{r.steward}{r.steward_status !== "active" && <> <Badge tone="amber">inactive</Badge></>}</> : <Badge tone="amber">none</Badge>}</Td>
              <Td className="text-xs">{fmtDate(r.registered_at, ctx.tenant.timezone)}<div className="text-ink/60">{r.registered_by_name ?? "system"}</div></Td>
            </tr>
          ))}
        </Table>
        {rows.length > 500 && <p className="mt-2 text-xs text-ink/60">Showing the first 500 of {rows.length}. Narrow the search.</p>}
      </Card>
    </>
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
  const userId = user && /^[0-9a-f-]{36}$/i.test(user) ? user : null;
  const { rows, tables, users } = await withTenant({ tenantId: ctx.tenant.id, userId: ctx.user.id }, async (tx) => {
    const rows = await recentChanges(tx, { table: table || null, userId, limit: 200 });
    const tables = await tx<{ table_name: string }[]>`SELECT DISTINCT table_name FROM record_changes ORDER BY 1`;
    const users = await tx<{ id: string; display_name: string }[]>`
      SELECT id, display_name FROM users WHERE id IN (SELECT DISTINCT changed_by FROM record_changes WHERE changed_by IS NOT NULL) ORDER BY 2`;
    return { rows, tables, users };
  });
  return (
    <>
      <SectionIntro text="Every insert, change and deletion, written by the database itself as it happens, with who made it. Nobody can edit or remove an entry, the app included. Passwords and secrets are never copied in." />
      <Card>
        <form className="mb-4 grid gap-3 sm:grid-cols-[1fr_1fr_auto]" action="/registration/registry">
          <input type="hidden" name="tab" value="changes" />
          <div><label className={labelCls} htmlFor="ch-table">Records</label>
            <select id="ch-table" name="table" defaultValue={table ?? ""} className={inputCls}>
              <option value="">All</option>
              {tables.map((t) => <option key={t.table_name} value={t.table_name}>{tableLabel(t.table_name)}</option>)}
            </select></div>
          <div><label className={labelCls} htmlFor="ch-user">Changed by</label>
            <select id="ch-user" name="user" defaultValue={userId ?? ""} className={inputCls}>
              <option value="">Anyone</option>
              {users.map((u) => <option key={u.id} value={u.id}>{u.display_name}</option>)}
            </select></div>
          <div className="flex items-end"><button className={btnPrimary}>Filter</button></div>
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
    </>
  );
}

export async function HealthSection() {
  const ctx = await requireContext();
  if (registryScope(ctx.principal) !== "all") {
    return <Card><p className="text-sm text-ink/70">The traceability checks cover the whole diocese, so they are for diocesan oversight roles.</p></Card>;
  }
  const checks = await withTenant({ tenantId: ctx.tenant.id, userId: ctx.user.id }, (tx) => registryHealth(tx));
  const bad = checks.filter((c) => c.count > 0).length;
  return (
    <>
      <SectionIntro text="Checks that every record traces back to Registration, has an owner and a steward, and is covered by the change log." />
      <div className={`mb-5 rounded-2xl border-2 px-5 py-4 text-sm font-bold ${bad ? "border-amber-400 bg-amber-50 text-amber-900" : "border-mint bg-mint/10 text-ocean"}`}>
        {bad ? `${bad} of ${checks.length} checks need attention.` : `All ${checks.length} checks pass.`}
      </div>
      <div className="grid gap-4 lg:grid-cols-2">
        {checks.map((c) => (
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
