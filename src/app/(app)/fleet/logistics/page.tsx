import { FeaturePage } from "@/components/FeaturePage";
import { DriversSection, RequestsSection } from "../_sections/Logistics";
import { WorkbookSection } from "../_sections/Workbook";

export const metadata = { title: "Trips & workbook · Fleet" };

export default async function Page({ searchParams }: { searchParams: Promise<{ tab?: string; from?: string; to?: string; vehicle?: string }> }) {
  const { tab, from, to, vehicle } = await searchParams;
  return (
    <FeaturePage moduleSlug="fleet" subSlug="logistics" tab={tab} sections={{
      requests: () => <RequestsSection />,
      trips: () => <WorkbookSection from={from} to={to} vehicle={vehicle} />,
      drivers: () => <DriversSection />,
    }} />
  );
}
