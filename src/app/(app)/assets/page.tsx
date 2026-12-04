import { FeaturePage } from "@/components/FeaturePage";
import { ExpiringSection, MapSection, OverviewSection } from "./_sections/Overview";

export const metadata = { title: "Overview · Assets" };

export default async function Page({ searchParams }: { searchParams: Promise<{ tab?: string }> }) {
  const { tab } = await searchParams;
  return (
    <FeaturePage moduleSlug="assets" subSlug="" tab={tab} sections={{
      overview: () => <OverviewSection />,
      map: () => <MapSection />,
      expiring: () => <ExpiringSection />,
    }} />
  );
}
