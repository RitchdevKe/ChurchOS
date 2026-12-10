import { Check, Search, X } from "lucide-react";
import { requireContext } from "@/lib/auth/session";
import { withTenant } from "@/lib/db";
import { can } from "@/lib/rbac/authz";
import { WIDGETS, WIDGET_CATEGORIES } from "@/lib/widgets";
import { ActionForm } from "@/components/ActionForm";
import { LiveToggle } from "@/components/LiveToggle";
import { Badge, Card, NoAccess, btnDanger, btnMint, inputCls, labelCls } from "@/components/ui";
import { bulkRoleWidgets, toggleRoleWidget } from "../access-actions";

export default async function WidgetsSection({ role, category, q }: { role?: string; category?: string; q?: string }) {
  const ctx = await requireContext();
  if (!can(ctx.principal, "settings.access.view")) return <NoAccess />;
  const admin = can(ctx.principal, "settings.access.administer");
  const { roles, hidden } = await withTenant({ tenantId: ctx.tenant.id, userId: ctx.user.id }, async (tx) => {
    const roles = await tx<{ id: string; name: string }[]>`SELECT id, name FROM roles ORDER BY name`;
    const roleId = roles.find((r) => r.id === role)?.id ?? roles[0]?.id;
    const hidden = new Set((await tx<{ widget_code: string }[]>`
      SELECT widget_code FROM role_widgets WHERE role_id = ${roleId ?? null} AND NOT visible`).map((r) => r.widget_code));
    return { roles, hidden };
  });
  const current = roles.find((r) => r.id === role) ?? roles[0];
  if (!current) return <Card><p className="text-sm">No roles yet.</p></Card>;

  const term = (q ?? "").trim().toLowerCase();
  const rows = WIDGETS.filter((w) => (!category || w.category === category)
    && (!term || w.label.toLowerCase().includes(term) || w.description.toLowerCase().includes(term)));
  const visibleCount = rows.filter((w) => !hidden.has(w.code)).length;

  return (
    <div className="space-y-5">
      <Card>
        <form className="flex flex-wrap items-end gap-3" role="search">
          <div className="min-w-[220px] flex-1">
            <label className={labelCls} htmlFor="role">Role</label>
            <select id="role" name="role" defaultValue={current.id} className={inputCls}>
              {roles.map((r) => <option key={r.id} value={r.id}>{r.name}</option>)}
            </select>
          </div>
          <div>
            <label className={labelCls} htmlFor="category">Category</label>
            <select id="category" name="category" defaultValue={category ?? ""} className={inputCls}>
              <option value="">All categories</option>
              {WIDGET_CATEGORIES.map((c) => <option key={c}>{c}</option>)}
            </select>
          </div>
          <label className="relative">
            <span className={labelCls}>Search</span>
            <Search className="pointer-events-none absolute bottom-2.5 left-3 h-4 w-4 text-ink/40" />
            <input name="q" defaultValue={q} placeholder="Widget..." className={`${inputCls} w-48 pl-9`} />
          </label>
          <button type="submit" className="rounded-lg bg-ocean px-4 py-2 text-sm font-bold text-white hover:bg-ocean-700">Apply</button>
        </form>
      </Card>

      <Card>
        <div className="mb-4 flex flex-wrap items-center gap-3">
          <h2 className="text-lg font-black text-ocean">{current.name}</h2>
          <Badge tone="mint">{visibleCount} / {rows.length} visible</Badge>
          {admin && rows.length > 0 && (
            <div className="ml-auto flex gap-2">
              <ActionForm action={bulkRoleWidgets} submitLabel="Show listed" submitClassName={btnMint}>
                <input type="hidden" name="roleId" value={current.id} /><input type="hidden" name="value" value="show" />
                {rows.map((w) => <input key={w.code} type="hidden" name="codes" value={w.code} />)}
              </ActionForm>
              <ActionForm action={bulkRoleWidgets} submitLabel="Hide listed" submitClassName={btnDanger}>
                <input type="hidden" name="roleId" value={current.id} /><input type="hidden" name="value" value="hide" />
                {rows.map((w) => <input key={w.code} type="hidden" name="codes" value={w.code} />)}
              </ActionForm>
            </div>
          )}
        </div>
        <div className="overflow-x-auto rounded-xl border border-ice-200">
          <table className="w-full min-w-[680px] text-sm">
            <thead className="bg-ocean text-[11px] uppercase tracking-wider text-white">
              <tr>
                <th scope="col" className="px-3 py-2.5 text-left font-bold">Widget</th>
                <th scope="col" className="px-3 py-2.5 text-left font-bold">Category</th>
                <th scope="col" className="px-3 py-2.5 text-center font-bold">Status</th>
                <th scope="col" className="px-3 py-2.5 text-right font-bold">Visibility</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-ice-200 bg-white">
              {!rows.length && <tr><td colSpan={4} className="p-4 text-ink/65">No widgets match your filters.</td></tr>}
              {rows.map((w) => {
                const on = !hidden.has(w.code);
                return (
                  <tr key={w.code} className="hover:bg-ice/40">
                    <td className="px-3 py-2.5"><div className="font-semibold text-ink">{w.label}</div><div className="text-xs text-ink/60">{w.description}</div></td>
                    <td className="px-3 py-2.5"><Badge>{w.category}</Badge></td>
                    <td className="px-3 py-2.5 text-center">
                      {on ? <span className="inline-grid h-6 w-6 place-items-center rounded-full bg-mint/25 text-ocean-900"><Check className="h-3.5 w-3.5" /></span>
                        : <span className="inline-grid h-6 w-6 place-items-center rounded-full bg-red-50 text-red-700"><X className="h-3.5 w-3.5" /></span>}
                    </td>
                    <td className="px-3 py-2.5">
                      <LiveToggle on={on} disabled={!admin} label={`${w.label} for ${current.name}`} onText="Show" offText="Hide"
                        action={toggleRoleWidget.bind(null, current.id, w.code)} />
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
        <p className="mt-3 text-xs text-ink/60">
          A person with several roles sees a widget if any of their roles shows it. Hiding a widget only tidies the dashboard:
          data access is always decided by permissions and scope.
        </p>
      </Card>
    </div>
  );
}
