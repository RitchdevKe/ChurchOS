import Link from "next/link";
import { Check, Lock, Pencil, Search, UserPlus, X } from "lucide-react";
import { requireContext } from "@/lib/auth/session";
import { withTenant } from "@/lib/db";
import { can } from "@/lib/rbac/authz";
import { ACTIONS } from "@/lib/rbac/catalogue";
import { makerCheckerPairs, sodProblem } from "@/lib/settings/guards";
import { heldRoles, loadRoles } from "@/lib/settings/queries";
import { ActionForm } from "@/components/ActionForm";
import { Badge, Card, Field, NoAccess, btnGhost, btnPrimary, inputCls, labelCls } from "@/components/ui";
import { createRole } from "../access-actions";

const SHORT: Record<string, string> = {
  view: "View", create: "Create", edit_draft: "Edit", submit: "Submit", verify: "Verify", approve: "Approve", reject: "Reject",
  post: "Post", pay: "Pay", reverse: "Reverse", export: "Export", configure: "Configure", administer: "Admin",
};

export default async function RoleMatrixSection({ q }: { q?: string }) {
  const ctx = await requireContext();
  if (!can(ctx.principal, "settings.access.view")) return <NoAccess />;
  const admin = can(ctx.principal, "settings.access.administer");
  const { roles, held } = await withTenant({ tenantId: ctx.tenant.id, userId: ctx.user.id }, async (tx) => ({
    roles: await loadRoles(tx), held: await heldRoles(tx, ctx.user.id),
  }));
  const term = (q ?? "").trim().toLowerCase();
  const shown = term ? roles.filter((r) => r.name.toLowerCase().includes(term) || r.code.includes(term)) : roles;

  return (
    <div className="space-y-5">
      <Card>
        <div className="mb-4 flex flex-wrap items-center gap-3">
          <h2 className="text-lg font-black text-ocean">Roles <span className="text-ink/40">({roles.length})</span></h2>
          <Badge tone="mint">Click a cell to manage that action</Badge>
          <form className="flex flex-wrap items-center gap-2 sm:ml-auto" role="search">
            <input type="hidden" name="tab" value="matrix" />
            <label className="relative">
              <span className="sr-only">Search roles</span>
              <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-ink/40" />
              <input name="q" defaultValue={q} placeholder="Search role..." className={`${inputCls} w-56 pl-9`} />
            </label>
            <button type="submit" className={btnPrimary}>Search</button>
            {term && <Link href="?tab=matrix" className={btnGhost}>Clear</Link>}
          </form>
          <Link href="/registration/people?tab=users" className={btnGhost}><UserPlus className="h-4 w-4" />Add system user</Link>
        </div>

        <div className="overflow-x-auto rounded-xl border border-ice-200">
          <table className="w-full min-w-[1100px] text-sm">
            <thead className="bg-ocean text-[11px] uppercase tracking-wider text-white">
              <tr>
                <th scope="col" className="sticky left-0 z-10 bg-ocean px-3 py-2.5 text-left font-bold">Role</th>
                {ACTIONS.map((a) => <th key={a} scope="col" className="px-1.5 py-2.5 text-center font-bold">{SHORT[a]}</th>)}
                <th scope="col" className="px-3 py-2.5 text-right font-bold">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-ice-200 bg-white">
              {!shown.length && <tr><td colSpan={ACTIONS.length + 2} className="p-4 text-ink/65">No roles match your search.</td></tr>}
              {shown.map((r) => {
                const byAction = Object.fromEntries(ACTIONS.map((a) => [a, r.perms.filter((c) => c.endsWith("." + a)).length]));
                const mine = held.has(r.id);
                const sod = sodProblem(r.perms);
                const pairs = makerCheckerPairs(r.perms);
                return (
                  <tr key={r.id} className="hover:bg-ice/50">
                    <td className="sticky left-0 z-10 bg-white px-3 py-2.5 align-top">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className="font-bold text-ocean">{r.name}</span>
                        {r.holders > 0 && <Badge>{r.holders} user{r.holders === 1 ? "" : "s"}</Badge>}
                        {r.requires_mfa && <Badge tone="mint">MFA</Badge>}
                        {!r.is_system && <Badge tone="grey">custom</Badge>}
                        {mine && <span title="You hold this role, so another administrator must change it"><Lock className="h-3.5 w-3.5 text-ink/40" /></span>}
                      </div>
                      <div className="font-mono text-[11px] uppercase text-ink/50">{r.code}</div>
                      {sod && <div className="mt-1 text-[11px] font-semibold text-red-700">{sod}</div>}
                      {pairs.length > 0 && <div className="mt-1 text-[11px] text-amber-800" title={pairs.join(", ")}>Creates and approves {pairs.length} record type{pairs.length === 1 ? "" : "s"}: maker-checker applies per record</div>}
                    </td>
                    {ACTIONS.map((a) => (
                      <td key={a} className="px-1 py-2.5 text-center align-middle">
                        <Link href={`/settings/permissions?role=${r.id}&action=${a}`} title={`${r.name}: ${byAction[a]} ${SHORT[a].toLowerCase()} permission(s)`}
                          className="inline-flex flex-col items-center">
                          {byAction[a] > 0
                            ? <span className="grid h-7 w-7 place-items-center rounded-lg bg-mint/20 text-ocean-900 ring-1 ring-mint/50"><Check className="h-4 w-4" /></span>
                            : <span className="grid h-7 w-7 place-items-center text-ink/25"><X className="h-3.5 w-3.5" /></span>}
                          {byAction[a] > 0 && <span className="text-[10px] font-bold tabular-nums text-ink/50">{byAction[a]}</span>}
                        </Link>
                      </td>
                    ))}
                    <td className="px-3 py-2.5 text-right align-middle">
                      <Link href={`/settings/permissions?role=${r.id}`} className="inline-flex items-center gap-1 rounded-lg border-2 border-ocean/15 px-2.5 py-1 text-xs font-bold text-ocean hover:bg-ice">
                        <Pencil className="h-3.5 w-3.5" />{admin && !mine ? "Edit" : "View"}
                      </Link>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
        <p className="mt-3 text-xs text-ink/60">
          Each tick counts the role&apos;s permissions with that action across all modules. Roles grant nothing until they are assigned for a scope.
          Administrators cannot change a role they hold, and access administrators cannot hold financial approval rights.
        </p>
      </Card>

      {admin && (
        <Card title="New role">
          <ActionForm action={createRole} submitLabel="Create role" className="grid gap-4 md:grid-cols-3">
            <Field label="Role name" name="name" required placeholder="e.g. Parish Secretary" />
            <div>
              <label className={labelCls} htmlFor="copyFrom">Start from</label>
              <select id="copyFrom" name="copyFrom" className={inputCls} defaultValue="">
                <option value="">No permissions</option>
                {roles.map((r) => <option key={r.id} value={r.id}>Copy of {r.name}</option>)}
              </select>
            </div>
            <Field label="Description" name="description" placeholder="What this role is for" />
          </ActionForm>
        </Card>
      )}
    </div>
  );
}
