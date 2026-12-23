import { requireContext } from "@/lib/auth/session";
import { withTenant } from "@/lib/db";
import { can } from "@/lib/rbac/authz";
import { requestUnits } from "@/lib/fleet/booking";
import { isoToLocal } from "@/lib/fleet/ops";
import { NoAccess } from "@/components/ui";
import { VehicleRequest } from "./VehicleRequest";

export const metadata = { title: "Request a vehicle" };

export default async function Page() {
  const ctx = await requireContext();
  if (!can(ctx.principal, "fleet.trip.create")) return <NoAccess />;
  const units = await withTenant({ tenantId: ctx.tenant.id, userId: ctx.user.id }, (tx) => requestUnits(tx, ctx.principal));
  const tomorrow = isoToLocal(new Date(Date.now() + 86400_000), ctx.tenant.timezone).slice(0, 10);
  return <VehicleRequest units={units} departAt={`${tomorrow}T08:00`} returnAt={`${tomorrow}T17:00`} />;
}
