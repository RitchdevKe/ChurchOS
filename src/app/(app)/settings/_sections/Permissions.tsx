import Link from "next/link";
import { Check, Lock, Search, X } from "lucide-react";
import { requireContext } from "@/lib/auth/session";
import { withTenant } from "@/lib/db";
import { can } from "@/lib/rbac/authz";
import { ACTIONS, PERMISSIONS } from "@/lib/rbac/catalogue";
import { MODULES } from "@/lib/modules";
import { heldRoles, loadRoles } from "@/lib/settings/queries";
import { ActionForm } from "@/components/ActionForm";
import { LiveToggle } from "@/components/LiveToggle";
import { Badge, Card, Field, NoAccess, btnDanger, btnGhost, btnMint, inputCls, labelCls } from "@/components/ui";
import { bulkRolePermissions, toggleRolePermission, toggleUserPermission, updateRoleDetails } from "../access-actions";

// Service requests belong to every department, so they are not a menu module of their own.
const PERMISSION_MODULES = [{ value: "requests", label: "Service requests" }, ...MODULES.map((m) => ({ value: m.permPrefix, label: m.label }))];
const MODULE_LABEL = Object.fromEntries(PERMISSION_MODULES.map((m) => [m.value, m.label]));
const ACTION_LABEL: Record<string, string> = { edit_draft: "edit draft", administer: "administer" };

export default async function PermissionsSection({ role, user, module, action, q }: {
  role?: string; user?: string; module?: string; action?: string; q?: string;
}) {
  const ctx = await requireContext();
  if (!can(ctx.principal, "settings.access.view")) return <NoAccess />;
  const admin = can(ctx.principal, "settings.access.administer");

  const { roles, held, holders, denied } = await withTenant({ tenantId: ctx.tenant.id, userId: ctx.user.id }, async (tx) => {
    const roles = await loadRoles(tx);
    const roleId = roles.find((r) => r.id === role)?.id ?? roles[0]?.id;
    const holders = roleId ? await tx<{ id: string; display_name: string }[]>`
      SELECT DISTINCT u.id, u.display_name FROM role_assignments ra JOIN users u ON u.id = ra.user_id
       WHERE ra.role_id = ${roleId} AND ra.valid_from <= now() AND (ra.valid_to IS NULL OR ra.valid_to > now())
       ORDER BY u.display_name` : [];
    const userId = holders.find((h) => h.id === user)?.id ?? null;
    const denied = userId ? new Set((await tx<{ permission_code: string }[]>`
      SELECT permission_code FROM user_permission_denials WHERE user_id = ${userId} AND valid_to IS NULL`).map((r) => r.permission_code)) : new Set<string>();
    return { roles, held: await heldRoles(tx, ctx.user.id), holders, denied };
  });

  const current = roles.find((r) => r.id === role) ?? roles[0];
  if (!current) return <Card><p className="text-sm">No roles yet.</p></Card>;
  const person = holders.find((h) => h.id === user) ?? null;
  const has = new Set(current.perms);
  const mine = held.has(current.id);
  const canEditRole = admin && !mine;
  const canEditPerson = admin && !!person && person.id !== ctx.user.id;

  const term = (q ?? "").trim().toLowerCase();
  const rows = PERMISSIONS.filter((p) => {
    const [m, , a] = p.code.split(".");
    return (!module || m === module) && (!action || a === action)
      && (!term || p.code.includes(term) || p.description.toLowerCase().includes(term));
  });
  const allowedCount = rows.filter((p) => has.has(p.code) && !denied.has(p.code)).length;
  const groups = [...new Set(rows.map((p) => p.code.split(".")[0]))];

  return (
    <div className="space-y-5">
      <Card>
        <form className="flex flex-wrap items-end gap-3" role="search">
          <div className="min-w-[200px] flex-1">
            <label className={labelCls} htmlFor="role">Role</label>
            <select id="role" name="role" defaultValue={current.id} className={inputCls}>
              {roles.map((r) => <option key={r.id} value={r.id}>{r.name}</option>)}
            </select>
          </div>
          <div className="min-w-[200px] flex-1">
            <label className={labelCls} htmlFor="user">Applies to</label>
            <select id="user" name="user" defaultValue={person?.id ?? ""} className={inputCls}>
              <option value="">All users in role (default)</option>
              {holders.map((h) => <option key={h.id} value={h.id}>{h.display_name} only</option>)}
            </select>
          </div>
          <div>
            <label className={labelCls} htmlFor="module">Module</label>
            <select id="module" name="module" defaultValue={module ?? ""} className={inputCls}>
              <option value="">All modules</option>
              {PERMISSION_MODULES.map((m) => <option key={m.value} value={m.value}>{m.label}</option>)}
            </select>
          </div>
          <div>
            <label className={labelCls} htmlFor="action">Action</label>
            <select id="action" name="action" defaultValue={action ?? ""} className={inputCls}>
              <option value="">All actions</option>
              {ACTIONS.map((a) => <option key={a} value={a}>{ACTION_LABEL[a] ?? a}</option>)}
            </select>
          </div>
          <label className="relative">
            <span className={labelCls}>Search</span>
            <Search className="pointer-events-none absolute bottom-2.5 left-3 h-4 w-4 text-ink/40" />
            <input name="q" defaultValue={q} placeholder="Permission..." className={`${inputCls} w-48 pl-9`} />
          </label>
          <button type="submit" className="rounded-lg bg-ocean px-4 py-2 text-sm font-bold text-white hover:bg-ocean-700">Apply</button>
          {(person || module || action || term) && <Link href={`/settings/permissions?role=${current.id}`} className={btnGhost}>Clear filters</Link>}
        </form>
      </Card>

      <Card>
        <div className="mb-4 flex flex-wrap items-center gap-3">
          <h2 className="text-lg font-black text-ocean">{person ? person.display_name : current.name}</h2>
          <Badge tone="mint">{allowedCount} / {rows.length} allowed</Badge>
          {current.requires_mfa && <Badge>MFA required</Badge>}
          {mine && <span className="inline-flex items-center gap-1 text-xs font-semibold text-ink/60"><Lock className="h-3.5 w-3.5" />You hold this role: another administrator must change it.</span>}
          {person && <span className="text-xs text-ink/60">Switching a permission off here restricts only {person.display_name}, whatever role grants it. It cannot add permissions the role lacks.</span>}
          {!person && canEditRole && rows.length > 0 && (
            <div className="ml-auto flex gap-2">
              <ActionForm action={bulkRolePermissions} submitLabel="Allow all shown" submitClassName={btnMint}
                confirm={`Grant all ${rows.length} shown permissions to ${current.name}?`}>
                <input type="hidden" name="roleId" value={current.id} /><input type="hidden" name="value" value="allow" />
                {rows.map((p) => <input key={p.code} type="hidden" name="codes" value={p.code} />)}
              </ActionForm>
              <ActionForm action={bulkRolePermissions} submitLabel="Deny all shown" submitClassName={btnDanger}
                confirm={`Remove all ${rows.length} shown permissions from ${current.name}?`}>
                <input type="hidden" name="roleId" value={current.id} /><input type="hidden" name="value" value="deny" />
                {rows.map((p) => <input key={p.code} type="hidden" name="codes" value={p.code} />)}
              </ActionForm>
            </div>
          )}
        </div>

        <div className="overflow-x-auto rounded-xl border border-ice-200">
          <table className="w-full min-w-[760px] text-sm">
            <thead className="bg-ocean text-[11px] uppercase tracking-wider text-white">
              <tr>
                <th scope="col" className="px-3 py-2.5 text-left font-bold">Permission</th>
                <th scope="col" className="px-3 py-2.5 text-left font-bold">Action</th>
                <th scope="col" className="px-3 py-2.5 text-center font-bold">Status</th>
                <th scope="col" className="px-3 py-2.5 text-right font-bold">{person ? "For this person" : "For the role"}</th>
              </tr>
            </thead>
            {groups.map((g) => (
              <tbody key={g} className="divide-y divide-ice-200 bg-white">
                <tr className="bg-ice/70"><th colSpan={4} scope="colgroup" className="px-3 py-1.5 text-left text-xs font-extrabold uppercase tracking-wider text-ocean">{MODULE_LABEL[g] ?? g}</th></tr>
                {rows.filter((p) => p.code.startsWith(g + ".")).map((p) => {
                  const inRole = has.has(p.code);
                  const allowed = inRole && !denied.has(p.code);
                  const a = p.code.split(".")[2];
                  return (
                    <tr key={p.code} className="hover:bg-ice/40">
                      <td className="px-3 py-2">
                        <div className="font-semibold text-ink">{p.description}</div>
                        <div className="font-mono text-[11px] text-ink/50">{p.code}{p.sensitive && <span className="ml-2 rounded bg-amber-100 px-1.5 py-0.5 font-sans text-[10px] font-bold text-amber-900">sensitive</span>}</div>
                      </td>
                      <td className="px-3 py-2"><Badge tone="grey">{ACTION_LABEL[a] ?? a}</Badge></td>
                      <td className="px-3 py-2 text-center">
                        {allowed
                          ? <span className="inline-grid h-6 w-6 place-items-center rounded-full bg-mint/25 text-ocean-900"><Check className="h-3.5 w-3.5" /></span>
                          : <span className="inline-grid h-6 w-6 place-items-center rounded-full bg-red-50 text-red-700"><X className="h-3.5 w-3.5" /></span>}
                      </td>
                      <td className="px-3 py-2">
                        {person
                          ? inRole
                            ? <LiveToggle on={allowed} disabled={!canEditPerson} label={`${p.code} for ${person.display_name}`}
                                action={toggleUserPermission.bind(null, person.id, p.code)} />
                            : <div className="text-right text-xs text-ink/50">Not in role</div>
                          : <LiveToggle on={inRole} disabled={!canEditRole} label={`${p.code} for ${current.name}`}
                              action={toggleRolePermission.bind(null, current.id, p.code)} />}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            ))}
          </table>
        </div>
        {rows.length === 0 && <p className="py-6 text-center text-sm text-ink/50">No permissions match these filters.</p>}
      </Card>

      {canEditRole && !person && (
        <Card title="Role details">
          <ActionForm action={updateRoleDetails} submitLabel="Save role" resetOnSuccess={false} className="grid gap-4 md:grid-cols-3">
            <input type="hidden" name="roleId" value={current.id} />
            <Field label="Name" name="name" defaultValue={current.name} required />
            <Field label="Description" name="description" defaultValue={current.description} className="md:col-span-2" />
            <label className="flex items-center gap-2 text-sm font-semibold text-ocean md:col-span-3">
              <input type="checkbox" name="requiresMfa" value="on" defaultChecked={current.requires_mfa} className="h-4 w-4 accent-ocean" />
              Require two-step verification (always on for roles with approval, posting, payment, configuration or sensitive permissions)
            </label>
          </ActionForm>
        </Card>
      )}
    </div>
  );
}
