import Link from "next/link";
import { requireContext } from "@/lib/auth/session";
import { withTenant } from "@/lib/db";
import { can } from "@/lib/rbac/authz";
import { listTrips } from "@/lib/fleet/ops-queries";
import { SERVICE, listService } from "@/lib/requests/service";
import { ServiceCards } from "@/components/ServiceCards";
import { TripCards } from "@/components/TripCards";
import { Card, NoAccess, PageHeader, btnPrimary } from "@/components/ui";

export const metadata = { title: "My requests" };

export default async function Page() {
  const ctx = await requireContext();
  const p = ctx.principal;
  const vehicles = can(p, "fleet.trip.create"), services = can(p, SERVICE.create);
  if (!vehicles && !services) return <NoAccess />;
  const { trips, asked } = await withTenant({ tenantId: ctx.tenant.id, userId: ctx.user.id }, async (tx) => ({
    trips: vehicles ? await listTrips(tx, p, { mine: true, limit: 50 }) : [],
    asked: services ? await listService(tx, p, { mine: true, limit: 50 }) : [],
  }));
  return (
    <div className="mx-auto max-w-2xl space-y-6">
      <PageHeader title="My requests" actions={<Link href="/requests/new" className={btnPrimary}>New request</Link>} />
      {!trips.length && !asked.length && <Card><p className="text-sm text-ink/70">You have not requested anything yet.</p></Card>}
      {asked.length > 0 && <section><h2 className="mb-2 font-extrabold text-ocean">Sent to departments</h2><ServiceCards rows={asked} tz={ctx.tenant.timezone} /></section>}
      {trips.length > 0 && <section><h2 className="mb-2 font-extrabold text-ocean">Vehicles</h2><TripCards trips={trips} tz={ctx.tenant.timezone} /></section>}
    </div>
  );
}
