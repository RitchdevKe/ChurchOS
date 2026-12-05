import { FeaturePage } from "@/components/FeaturePage";
import { ChangesSection, HealthSection, RecordsSection } from "../_sections/Registry";

export const metadata = { title: "Registry · Registration" };

export default async function Page({ searchParams }: {
  searchParams: Promise<{ tab?: string; kind?: string; q?: string; owner?: string; table?: string; user?: string }>;
}) {
  const { tab, kind, q, owner, table, user } = await searchParams;
  return (
    <FeaturePage moduleSlug="registration" subSlug="registry" tab={tab} sections={{
      records: () => <RecordsSection kind={kind} q={q} owner={owner} />,
      changes: () => <ChangesSection table={table} user={user} />,
      health: () => <HealthSection />,
    }} />
  );
}
