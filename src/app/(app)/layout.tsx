import { requireContext } from "@/lib/auth/session";
import { signOutAction } from "@/lib/auth/actions";
import { withTenant } from "@/lib/db";
import { menuFor } from "@/lib/modules";
import { can, canAccessModule } from "@/lib/rbac/authz";
import { SERVICE } from "@/lib/requests/service";
import { noticeCounts } from "@/lib/notifications";
import { AppShell } from "@/components/shell/AppShell";

export const dynamic = "force-dynamic";

function initials(name: string) {
  return name.split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0]!.toUpperCase()).join("") || "?";
}

export default async function AppLayout({ children }: { children: React.ReactNode }) {
  const ctx = await requireContext();
  const p = ctx.principal;

  // The menu lists only what this person can open, to keep it short on a phone;
  // the pages themselves still enforce permissions on the server.
  const nav = menuFor((m, s) => s.everyone || canAccessModule(p, m.permPrefix) && (!s.permission || can(p, s.permission)));
  const counts = await withTenant({ tenantId: ctx.tenant.id, userId: ctx.user.id }, (tx) => noticeCounts(tx, ctx.user.id));

  // Scope label for the header: whole diocese, or the assigned units.
  const tenantWide = p.grants.some((g) => g.scopeType === "tenant");
  let scopeLabel = "Whole diocese";
  if (!tenantWide) {
    const ids = [...new Set(p.grants.map((g) => g.scopeOrgUnitId).filter(Boolean))] as string[];
    const names = ids.length
      ? await withTenant({ tenantId: ctx.tenant.id, userId: ctx.user.id }, (tx) =>
          tx<{ name: string }[]>`SELECT name FROM org_units WHERE id = ANY(${ids}::uuid[]) ORDER BY name`)
      : [];
    scopeLabel = names.length === 0 ? "No scope assigned" : names.length === 1 ? names[0].name : `${names.length} units`;
  }

  const dateLabel = new Intl.DateTimeFormat("en-GB", {
    timeZone: ctx.tenant.timezone, day: "2-digit", month: "2-digit", year: "2-digit",
  }).format(new Date());

  return (
    <AppShell
      nav={nav} counts={counts} canRequest={can(p, "fleet.trip.create") || can(p, SERVICE.create)}
      hasDesk={can(p, SERVICE.work) || can(p, SERVICE.view) || can(p, SERVICE.decide)}
      user={{ displayName: ctx.user.displayName, email: ctx.user.email, initials: initials(ctx.user.displayName) }}
      tenant={{ name: ctx.tenant.name, scopeLabel, dateLabel, logoUrl: ctx.tenant.logoVersion ? `/api/branding/logo?v=${ctx.tenant.logoVersion}` : null }}
      signOut={signOutAction}
    >
      {children}
    </AppShell>
  );
}
