import Link from "next/link";
import {
  BookOpen, CarFront, Church, ClipboardList, FileText, HeartHandshake, Inbox, Landmark, Receipt, ReceiptText, Send, Settings, ShieldCheck, SquareCheckBig, Truck, Users, Wallet, type LucideIcon,
} from "lucide-react";
import { requireContext } from "@/lib/auth/session";
import { withTenant } from "@/lib/db";
import { can } from "@/lib/rbac/authz";
import { myApprovals } from "@/lib/approvals";
import { listTrips } from "@/lib/fleet/ops-queries";
import { SERVICE, listService } from "@/lib/requests/service";
import { ServiceCards } from "@/components/ServiceCards";
import { ApprovalList } from "@/components/ApprovalList";
import { TripCards } from "@/components/TripCards";

export const metadata = { title: "Quick stats · Dashboard" };

type Tile = { href: string; label: string; icon: LucideIcon; show: boolean; count?: number };

export default async function Page() {
  const ctx = await requireContext();
  const p = ctx.principal;
  const canRequest = can(p, "fleet.trip.create");
  const canAsk = can(p, SERVICE.create);
  const { approvals, trips, asked } = await withTenant({ tenantId: ctx.tenant.id, userId: ctx.user.id }, async (tx) => ({
    approvals: await myApprovals(tx, p),
    trips: canRequest ? await listTrips(tx, p, { mine: true, limit: 3 }) : [],
    asked: canAsk ? await listService(tx, p, { mine: true, limit: 3 }) : [],
  }));
  const hour = Number(new Intl.DateTimeFormat("en-GB", { timeZone: ctx.tenant.timezone, hour: "2-digit", hourCycle: "h23" }).format(new Date()));
  const greeting = hour < 12 ? "Good morning" : hour < 17 ? "Good afternoon" : "Good evening";
  const tiles: Tile[] = [
    { href: "/requests/vehicle", label: "Request a vehicle", icon: CarFront, show: canRequest },
    { href: "/requests/service/new", label: "Ask a department", icon: Send, show: canAsk },
    { href: "/approvals", label: "Approvals", icon: SquareCheckBig, show: true, count: approvals.length },
    { href: "/requests", label: "My requests", icon: ClipboardList, show: canRequest || canAsk },
    { href: "/requests/desk", label: "Department desk", icon: Inbox, show: can(p, SERVICE.work) || can(p, SERVICE.view) || can(p, SERVICE.decide) },
    { href: "/fleet?tab=vehicles", label: "Vehicles", icon: Truck, show: can(p, "fleet.vehicle.view") },
    { href: "/fleet/insurance", label: "Insurance", icon: ShieldCheck, show: can(p, "fleet.insurance.view") },
    { href: "/welfare/clergy", label: "Priests", icon: Church, show: can(p, "welfare.clergy.view") },
    { href: can(p, "welfare.study.view") ? "/welfare" : "/welfare/health-insurance", label: "Welfare", icon: HeartHandshake,
      show: can(p, "welfare.study.view") || can(p, "welfare.health.view") },
    { href: "/finance/collections", label: "Collections", icon: Wallet, show: can(p, "finance.collection.view") },
    { href: "/finance/receivables", label: "Invoices", icon: FileText, show: can(p, "finance.receivable.view") },
    { href: "/finance/payables", label: "Bills to pay", icon: ReceiptText, show: can(p, "finance.payable.view") },
    { href: "/expenditure/requests", label: "Expenses", icon: Receipt, show: can(p, "expenditure.request.view") },
    { href: "/finance/budgets", label: "Budgets", icon: Landmark, show: can(p, "finance.budget.view") },
    { href: "/accounting/journals", label: "Accounts", icon: BookOpen, show: can(p, "accounting.journal.view") },
    { href: "/registration/people", label: "People", icon: Users, show: can(p, "registration.person.view") || can(p, "registration.user.view") },
    { href: "/settings/roles", label: "Roles", icon: Settings, show: can(p, "settings.access.view") },
  ];
  return (
    <div className="mx-auto max-w-4xl space-y-6">
      <header className="rounded-3xl bg-ocean px-5 py-5 text-white">
        <p className="text-sm text-ice/85">{greeting}</p>
        <h1 className="text-xl font-extrabold sm:text-2xl">{ctx.user.displayName}</h1>
        <p className="mt-2 text-sm text-ice/85">{approvals.length
          ? `${approvals.length} ${approvals.length === 1 ? "item is" : "items are"} waiting for your approval.` : "Nothing is waiting for your approval."}</p>
      </header>

      <nav aria-label="Quick actions">
        <ul className="grid grid-cols-3 gap-2.5 sm:grid-cols-4 sm:gap-3 lg:grid-cols-6">
          {tiles.filter((t) => t.show).map((t) => (
            <li key={t.href}>
              <Link href={t.href} className="relative flex h-full min-h-28 flex-col items-center justify-center gap-2 rounded-2xl border border-ice-200 bg-white p-2 text-center shadow-sm hover:border-ocean/50">
                <span className="grid h-12 w-12 place-items-center rounded-full bg-ice text-ocean"><t.icon aria-hidden className="h-6 w-6" /></span>
                <span className="text-[13px] font-bold leading-tight text-ocean">{t.label}</span>
                {!!t.count && <span className="absolute right-2 top-2 grid h-6 min-w-6 place-items-center rounded-full bg-mint px-1.5 text-xs font-extrabold text-ocean-950">{t.count}</span>}
              </Link>
            </li>
          ))}
        </ul>
      </nav>

      {approvals.length > 0 && (
        <section>
          <SectionHead title="Waiting for you" href="/approvals" more={approvals.length > 3} />
          <ApprovalList rows={approvals.slice(0, 3)} tz={ctx.tenant.timezone} />
        </section>
      )}
      {(asked.length > 0 || trips.length > 0) && (
        <section className="space-y-2">
          <SectionHead title="My latest requests" href="/requests" more />
          {asked.length > 0 && <ServiceCards rows={asked} tz={ctx.tenant.timezone} />}
          {trips.length > 0 && <TripCards trips={trips} tz={ctx.tenant.timezone} />}
        </section>
      )}
    </div>
  );
}

function SectionHead({ title, href, more }: { title: string; href: string; more: boolean }) {
  return (
    <div className="mb-2 flex items-center justify-between">
      <h2 className="font-extrabold text-ocean">{title}</h2>
      {more && <Link href={href} className="py-2 text-sm font-bold text-ocean underline-offset-2 hover:underline">See all</Link>}
    </div>
  );
}
