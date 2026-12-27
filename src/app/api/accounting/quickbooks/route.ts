import { requireContext } from "@/lib/auth/session";
import { withTenant } from "@/lib/db";
import { audit } from "@/lib/audit/log";
import { canOnEntity } from "@/lib/accounting/queries";
import { booksOf } from "@/lib/finance/invoices";
import { isDate } from "@/lib/finance/calc";
import { journalsForExport } from "@/lib/accounting/export-query";
import { splitJournals, toDesktopIif, toOnlineCsv } from "@/lib/accounting/quickbooks-export";

export const dynamic = "force-dynamic";

/** Posted journals for QuickBooks: ?fe=&from=&to=&format=online|desktop&part=1 */
export async function GET(req: Request) {
  const ctx = await requireContext();
  const q = new URL(req.url).searchParams, fe = q.get("fe") ?? "", from = q.get("from") ?? "", to = q.get("to") ?? "", format = q.get("format"), part = Number(q.get("part") ?? "1");
  if (!/^[0-9a-f-]{36}$/i.test(fe) || !isDate(from) || !isDate(to) || to < from || !["online", "desktop"].includes(format ?? "") || !Number.isInteger(part) || part < 1) return new Response("Check the books, dates and format.", { status: 400 });
  const r = await withTenant({ tenantId: ctx.tenant.id, userId: ctx.user.id }, async (tx) => {
    const e = await booksOf(tx, fe);
    if (!e || !canOnEntity(ctx.principal, "accounting.journal.export", e)) return null;
    const all = await journalsForExport(tx, fe, from, to), set = format === "online" ? splitJournals(all)[part - 1] ?? [] : all;
    await audit(tx, { action: "accounting.journal.export", entityType: "financial_entities", entityId: fe, actorUserId: ctx.user.id, details: { from, to, format, part, journals: set.length } });
    return { set, code: e.code };
  });
  if (!r) return new Response("Forbidden", { status: 403 });
  const online = format === "online";
  return new Response(online ? toOnlineCsv(r.set) : toDesktopIif(r.set), { headers: {
    "Content-Type": online ? "text/csv; charset=utf-8" : "text/plain; charset=utf-8", "Cache-Control": "no-store",
    "Content-Disposition": `attachment; filename="quickbooks-${r.code}-${from}-to-${to}${online && part > 1 ? `-part${part}` : ""}.${online ? "csv" : "iif"}"` } });
}
