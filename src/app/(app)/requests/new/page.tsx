import Link from "next/link";
import { redirect } from "next/navigation";
import { CarFront, ChevronRight, Send } from "lucide-react";
import { requireContext } from "@/lib/auth/session";
import { can } from "@/lib/rbac/authz";
import { SERVICE } from "@/lib/requests/service";
import { NoAccess, PageHeader } from "@/components/ui";

export const metadata = { title: "New request" };

export default async function Page() {
  const { principal: p } = await requireContext();
  const choices = [
    { href: "/requests/vehicle", label: "A vehicle", text: "Choose the trip, then an available car.", icon: CarFront, show: can(p, "fleet.trip.create") },
    { href: "/requests/service/new", label: "Help from a department", text: "Repairs, documents, funds, welfare or anything else.", icon: Send, show: can(p, SERVICE.create) },
  ].filter((c) => c.show);
  if (!choices.length) return <NoAccess />;
  if (choices.length === 1) redirect(choices[0].href);
  return (
    <div className="mx-auto max-w-2xl">
      <PageHeader title="What do you need?" />
      <ul className="space-y-3">
        {choices.map((c) => (
          <li key={c.href}>
            <Link href={c.href} className="flex min-h-24 items-center gap-4 rounded-2xl border border-ice-200 bg-white p-4 shadow-sm hover:border-ocean/40">
              <span className="grid h-12 w-12 shrink-0 place-items-center rounded-full bg-ice text-ocean"><c.icon aria-hidden className="h-6 w-6" /></span>
              <span className="flex-1"><span className="block font-extrabold text-ocean">{c.label}</span><span className="block text-sm text-ink/75">{c.text}</span></span>
              <ChevronRight aria-hidden className="h-5 w-5 text-ocean/50" />
            </Link>
          </li>
        ))}
      </ul>
    </div>
  );
}
