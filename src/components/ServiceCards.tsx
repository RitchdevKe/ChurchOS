import Link from "next/link";
import { SERVICE_STATUS, type ServiceRow } from "@/lib/requests/service";
import { Badge, fmtDate, fmtDateTime } from "@/components/ui";

/** Service requests as cards: `desk` shows who asked and who has it, otherwise which department has it. */
export function ServiceCards({ rows, tz, desk = false }: { rows: ServiceRow[]; tz: string; desk?: boolean }) {
  return (
    <ul className="space-y-2">
      {rows.map((r) => (
        <li key={r.id}>
          <Link href={`/requests/service/${r.id}`} className="block rounded-2xl border border-ice-200 bg-white p-4 shadow-sm hover:border-ocean/40">
            <span className="flex items-start justify-between gap-3">
              <span className="min-w-0 font-extrabold text-ocean">{r.subject}</span>
              <span className="shrink-0"><Badge tone={SERVICE_STATUS[r.status].tone}>{SERVICE_STATUS[r.status].label}</Badge></span>
            </span>
            <span className="mt-1 block text-sm text-ink/75">{desk ? `${r.requester}${r.requester_unit ? `, ${r.requester_unit}` : ""}` : r.department}</span>
            {desk && <span className="block text-sm text-ink/75">{r.assignee ? `With ${r.assignee}` : "Not assigned"}</span>}
            <span className="block text-xs text-ink/65">{fmtDateTime(r.requested_at, tz)} · {r.number}{r.needed_by ? ` · needed by ${fmtDate(r.needed_by)}` : ""}</span>
            {r.urgent && ["received", "pending", "under_review"].includes(r.status) && <span className="mt-1 block text-xs font-bold text-amber-900">Urgent</span>}
          </Link>
        </li>
      ))}
    </ul>
  );
}
