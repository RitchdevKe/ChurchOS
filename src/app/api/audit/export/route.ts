import { requireContext } from "@/lib/auth/session";
import { withTenant } from "@/lib/db";
import { can } from "@/lib/rbac/authz";
import { audit } from "@/lib/audit/log";
import { auditFilters, auditSnapshot, queryAudit } from "@/lib/settings/audit-query";

export const dynamic = "force-dynamic";

const MAX_ROWS = 50_000;

/** CSV-safe cell: quoted, and formula-leading characters neutralised (CSV injection). */
function cell(v: unknown) {
  let s = v == null ? "" : typeof v === "string" ? v : v instanceof Date ? v.toISOString() : JSON.stringify(v);
  if (/^[=+\-@\t\r]/.test(s)) s = "'" + s;
  return `"${s.replace(/"/g, '""')}"`;
}

export async function GET(req: Request) {
  const ctx = await requireContext();
  if (!can(ctx.principal, "settings.audit.export")) return new Response("Forbidden", { status: 403 });
  const sp = new URL(req.url).searchParams;
  const filters = auditFilters(Object.fromEntries(["action", "actor", "outcome", "from", "to"].map((key) => [key, sp.get(key)])));
  const through = auditSnapshot(sp.get("through"));
  const rows = await withTenant({ tenantId: ctx.tenant.id, userId: ctx.user.id }, async (tx) => {
    const rows = await queryAudit(tx, filters, ctx.tenant.timezone, MAX_ROWS, 0, through);
    // Exports are audited (blueprint §9).
    await audit(tx, { action: "settings.audit.export", entityType: "audit_events", actorUserId: ctx.user.id, details: { filters, rows: rows.length } });
    return rows;
  });
  const lines = [["id", "occurred_at_utc", "actor", "action", "entity_type", "entity_id", "outcome", "details"].map(cell).join(",")];
  for (const e of rows) lines.push([e.id, e.occurred_at, e.actor ?? "system", e.action, e.entity_type, e.entity_id, e.outcome, e.details].map(cell).join(","));
  const stamp = new Date().toISOString().slice(0, 10);
  return new Response("﻿" + lines.join("\r\n"), {
    headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": `attachment; filename="audit-trail-${ctx.tenant.shortCode}-${stamp}.csv"`,
      "Cache-Control": "no-store",
    },
  });
}
