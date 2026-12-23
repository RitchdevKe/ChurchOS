import Link from "next/link";
import { requireContext } from "@/lib/auth/session";
import { withTenant } from "@/lib/db";
import { can } from "@/lib/rbac/authz";
import { listTrips } from "@/lib/fleet/ops-queries";
import { TripCards } from "@/components/TripCards";
import { Card, NoAccess, PageHeader, btnPrimary } from "@/components/ui";

export const metadata = { title: "My requests" };

export default async function Page() {
  const ctx = await requireContext();
  if (!can(ctx.principal, "fleet.trip.create")) return <NoAccess />;
  const trips = await withTenant({ tenantId: ctx.tenant.id, userId: ctx.user.id }, (tx) => listTrips(tx, ctx.principal, { mine: true, limit: 50 }));
  return (
    <div className="mx-auto max-w-2xl">
      <PageHeader title="My requests" actions={<Link href="/requests/vehicle" className={btnPrimary}>Request a vehicle</Link>} />
      {trips.length ? <TripCards trips={trips} tz={ctx.tenant.timezone} />
        : <Card><p className="text-sm text-ink/70">You have not requested anything yet.</p></Card>}
    </div>
  );
}
