import { requireContext } from "@/lib/auth/session";
import { withTenant } from "@/lib/db";
import { audit } from "@/lib/audit/log";
import { csvCell } from "@/lib/csv";
import { todayIn } from "@/lib/fleet/queries";
import { booksOf } from "@/lib/finance/invoices";
import { canOnEntity } from "@/lib/accounting/queries";
import { balanceSections, balanceSheet, incomeSections, incomeStatement, readBalanceQuery, readIncomeQuery, type Section } from "@/lib/accounting/statements";

export const dynamic = "force-dynamic";

// Plain numbers, so a spreadsheet can add them up (csvCell would turn a minus sign into text).
const amount = (v: bigint) => `${v < 0n ? "-" : ""}${(v < 0n ? -v : v) / 100n}.${String((v < 0n ? -v : v) % 100n).padStart(2, "0")}`;

/** A statement as a spreadsheet file: ?kind=income|balance&fe=&from=&to=&asOf=&compare= */
export async function GET(req: Request) {
  const ctx = await requireContext();
  const q = Object.fromEntries(new URL(req.url).searchParams) as Record<string, string | undefined>;
  if (!/^[0-9a-f-]{36}$/i.test(q.fe ?? "") || !["income", "balance"].includes(q.kind ?? "")) return new Response("Check the books and the statement.", { status: 400 });
  const r = await withTenant({ tenantId: ctx.tenant.id, userId: ctx.user.id }, async (tx) => {
    const e = await booksOf(tx, q.fe!);
    if (!e || !canOnEntity(ctx.principal, "accounting.journal.view", e) || !canOnEntity(ctx.principal, "accounting.journal.export", e)) return null;
    const today = todayIn(ctx.tenant.timezone);
    let sections: Section[], heads: [string, string | null], last: [string, bigint, bigint], stamp: string;
    if (q.kind === "income") {
      const a = await readIncomeQuery(tx, e, q, today), s = await incomeStatement(tx, e.id, a.range, a.prior);
      sections = incomeSections(s); last = ["Surplus or deficit", s.surplus.now, s.surplus.before];
      heads = [`${s.range.from} to ${s.range.to}`, s.hasPrior ? `${s.prior!.from} to ${s.prior!.to}` : null]; stamp = `${s.range.from}-to-${s.range.to}`;
    } else {
      const a = await readBalanceQuery(tx, e, q, today), s = await balanceSheet(tx, e, a.asOf, a.prior);
      sections = balanceSections(s); last = ["Liabilities and funds", s.totalLiabilities.now + s.totalFunds.now, s.totalLiabilities.before + s.totalFunds.before];
      heads = [s.asOf, s.hasPrior ? s.prior : null]; stamp = s.asOf;
    }
    await audit(tx, { action: "accounting.statement.export", entityType: "financial_entities", entityId: e.id, actorUserId: ctx.user.id, details: { kind: q.kind!, period: stamp } });
    return { e, sections, heads, last, stamp };
  });
  if (!r) return new Response("Forbidden", { status: 403 });
  const row = (section: string, group: string, code: string, name: string, now: bigint, before: bigint) =>
    [...[section, group, code, name].map(csvCell), amount(now), ...(r.heads[1] ? [amount(before)] : [])].join(",");
  const lines = [
    ["Section", "Group", "Code", "Account", `KES ${r.heads[0]}`, ...(r.heads[1] ? [`KES ${r.heads[1]}`] : [])].map(csvCell).join(","),
    ...r.sections.flatMap((s) => [
      ...s.groups.flatMap((g) => g.lines.map((l) => row(s.title, g.label, l.code, l.name, l.now, l.before))),
      ...(s.total ? [row(s.title, "", "", s.total.label, s.total.now, s.total.before)] : [])]),
    row("", "", "", ...r.last),
  ];
  return new Response("\uFEFF" + lines.join("\r\n") + "\r\n", { headers: {
    "Content-Type": "text/csv; charset=utf-8", "Cache-Control": "no-store",
    "Content-Disposition": `attachment; filename="${q.kind === "income" ? "income-statement" : "balance-sheet"}-${r.e.code}-${r.stamp}.csv"` } });
}
