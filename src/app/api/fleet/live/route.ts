import { requireContext } from "@/lib/auth/session";
import { withTenant } from "@/lib/db";
import { can } from "@/lib/rbac/authz";
import { loadVehicles, todayIn } from "@/lib/fleet/queries";
import { toMapVehicle } from "@/lib/fleet/map-data";

export const dynamic = "force-dynamic";

/** Latest position per vehicle in the caller's tracking scope (polled by the live map). */
export async function GET() {
  const ctx = await requireContext();
  if (!can(ctx.principal, "fleet.tracking.view")) return Response.json({ error: "Forbidden" }, { status: 403 });
  const rows = await withTenant({ tenantId: ctx.tenant.id, userId: ctx.user.id }, (tx) =>
    loadVehicles(tx, ctx.principal, todayIn(ctx.tenant.timezone), { permission: "fleet.tracking.view" }));
  return Response.json({ at: new Date().toISOString(), vehicles: rows.map(toMapVehicle) },
    { headers: { "Cache-Control": "no-store" } });
}
