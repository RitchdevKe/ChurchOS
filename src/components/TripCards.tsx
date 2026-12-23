import Link from "next/link";
import { TRIP_STATUS } from "@/lib/fleet/ops";
import type { TripRow } from "@/lib/fleet/ops-queries";
import { Badge, fmtDateTime } from "@/components/ui";

export function TripCards({ trips, tz }: { trips: TripRow[]; tz: string }) {
  return (
    <ul className="space-y-2">
      {trips.map((t) => (
        <li key={t.id}>
          <Link href={`/fleet/trips/${t.id}`} className="block rounded-2xl border border-ice-200 bg-white p-4 shadow-sm hover:border-ocean/40">
            <span className="flex items-start justify-between gap-3">
              <span className="min-w-0 truncate font-extrabold text-ocean">{t.destination}</span>
              <span className="shrink-0"><Badge tone={TRIP_STATUS[t.status].tone}>{TRIP_STATUS[t.status].label}</Badge></span>
            </span>
            <span className="mt-1 block text-sm text-ink/75">{t.registration_no} · {t.make} {t.model}</span>
            <span className="block text-xs text-ink/60">{fmtDateTime(t.depart_at, tz)} · {t.number}</span>
          </Link>
        </li>
      ))}
    </ul>
  );
}
