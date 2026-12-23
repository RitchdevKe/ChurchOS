import Link from "next/link";
import { ChevronRight } from "lucide-react";
import { money } from "@/lib/accounting/catalog";
import type { Approval } from "@/lib/approvals";
import { fmtDateTime } from "@/components/ui";

export function ApprovalList({ rows, tz }: { rows: Approval[]; tz: string }) {
  return (
    <ul className="space-y-2">
      {rows.map((a) => (
        <li key={a.kind + a.id}>
          <Link href={a.href} className="flex items-center gap-3 rounded-2xl border border-ice-200 bg-white p-4 shadow-sm hover:border-ocean/40">
            <span className="min-w-0 flex-1">
              <span className="block text-xs font-bold text-ink/65">{a.kind}</span>
              <span className="block truncate font-extrabold text-ocean">{a.title}</span>
              <span className="block truncate text-sm text-ink/75">{a.detail}</span>
              <span className="block text-xs text-ink/60">{a.who ? `${a.who}, ` : ""}{fmtDateTime(a.since, tz)}</span>
            </span>
            {a.amount && <span className="shrink-0 text-sm font-extrabold tabular-nums text-ocean">{money(a.amount)}</span>}
            <ChevronRight aria-hidden className="h-5 w-5 shrink-0 text-ocean/50" />
          </Link>
        </li>
      ))}
    </ul>
  );
}
