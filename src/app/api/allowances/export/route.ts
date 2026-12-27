import { requireContext } from "@/lib/auth/session";
import { withTenant } from "@/lib/db";
import { can } from "@/lib/rbac/authz";
import { audit } from "@/lib/audit/log";
import { csvCell } from "@/lib/csv";
import { ALLOWANCE_KINDS, CLERGY, CLERGY_STATUS, isMonth, listAllowances } from "@/lib/clergy/clergy";

export const dynamic = "force-dynamic";

/** The month's approved allowances as a CSV file, for the HR system to pay. */
export async function GET(req: Request) {
  const ctx = await requireContext();
  if (!can(ctx.principal, CLERGY.export)) return new Response("Forbidden", { status: 403 });
  const month = new URL(req.url).searchParams.get("month") ?? "";
  if (!isMonth(month)) return new Response("Choose a month, for example 2026-12", { status: 400 });
  const rows = await withTenant({ tenantId: ctx.tenant.id, userId: ctx.user.id }, async (tx) => {
    const rows = await listAllowances(tx, ctx.principal, { month, permission: CLERGY.export });
    await audit(tx, { action: "welfare.allowance.export", entityType: "clergy_allowances", actorUserId: ctx.user.id, details: { month, rows: rows.length } });
    return rows;
  });
  const lines = [["month", "person_id", "name", "unit", "clergy_status", "allowance", "amount_kes", "allowance_id"].map(csvCell).join(",")];
  for (const r of rows) lines.push([month, r.person_id, r.person, r.unit, r.clergy_status ? CLERGY_STATUS[r.clergy_status].label : "", ALLOWANCE_KINDS[r.kind],
    `${BigInt(r.monthly_minor) / 100n}.${String(BigInt(r.monthly_minor) % 100n).padStart(2, "0")}`, r.id].map(csvCell).join(","));
  return new Response("\ufeff" + lines.join("\r\n"), {
    headers: { "Content-Type": "text/csv; charset=utf-8", "Content-Disposition": `attachment; filename="clergy-allowances-${month}.csv"`, "Cache-Control": "no-store" },
  });
}
