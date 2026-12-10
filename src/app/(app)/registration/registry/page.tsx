import { FeaturePage } from "@/components/FeaturePage";
import { ChangesSection, HealthSection, RecordsSection } from "../_sections/Registry";

export const metadata = { title: "Registry · Registration" };

export default async function Page({ searchParams }: {
  searchParams: Promise<{ tab?: string; kind?: string; q?: string; owner?: string; page?: string; table?: string; user?: string }>;
}) {
  const { tab, kind, q, owner, page, table, user } = await searchParams;
  const registry = (navigation: React.ReactNode, content: React.ReactNode) => <>
    <header className="mb-4">
      <p className="text-xs font-extrabold uppercase tracking-wider text-ocean/75">Registration</p>
      <p aria-hidden className="mt-1 text-2xl font-black text-ocean">Registry</p>
    </header>
    {navigation}
    {content}
  </>;
  return (
    <FeaturePage moduleSlug="registration" subSlug="registry" tab={tab} navigationInSection={["records", "changes", "health"]} sections={{
      records: (navigation) => registry(navigation, <RecordsSection kind={kind} q={q} owner={owner} page={page} />),
      changes: (navigation) => registry(navigation, <ChangesSection table={table} user={user} />),
      health: (navigation) => registry(navigation, <HealthSection />),
    }} />
  );
}
