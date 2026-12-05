import { FeaturePage } from "@/components/FeaturePage";
import { DriversSection, RequestsSection, TripLogSection } from "../_sections/Logistics";

export const metadata = { title: "Trips & logistics · Fleet" };

export default async function Page({ searchParams }: { searchParams: Promise<{ tab?: string; from?: string; to?: string }> }) {
  const { tab, from, to } = await searchParams;
  return (
    <FeaturePage moduleSlug="fleet" subSlug="logistics" tab={tab} sections={{
      requests: () => <RequestsSection />,
      trips: () => <TripLogSection from={from} to={to} />,
      drivers: () => <DriversSection />,
    }} />
  );
}
