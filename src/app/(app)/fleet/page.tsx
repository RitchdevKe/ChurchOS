import { FeaturePage } from "@/components/FeaturePage";
import { MapSection, VehiclesSection, ValuationsSection, CustodySection, TrackingSection } from "./_sections/Fleet";

export const metadata = { title: "Fleet · Fleet & Logistics" };

export default async function Page({ searchParams }: { searchParams: Promise<{ tab?: string }> }) {
  const { tab } = await searchParams;
  return (
    <FeaturePage moduleSlug="fleet" subSlug="" tab={tab} sections={{
      map: () => <MapSection />,
      vehicles: () => <VehiclesSection />,
      valuations: () => <ValuationsSection />,
      custody: () => <CustodySection />,
      tracking: () => <TrackingSection />,
    }} />
  );
}
