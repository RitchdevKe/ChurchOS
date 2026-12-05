import { FeaturePage } from "@/components/FeaturePage";
import { AssociationsSection, LeaseMoneySection, LeasesSection } from "../_sections/Leasing";

export const metadata = { title: "Associations & leasing · Fleet" };

export default async function Page({ searchParams }: { searchParams: Promise<{ tab?: string; from?: string; to?: string }> }) {
  const { tab, from, to } = await searchParams;
  return (
    <FeaturePage moduleSlug="fleet" subSlug="leasing" tab={tab} sections={{
      associations: () => <AssociationsSection />,
      leases: () => <LeasesSection />,
      money: () => <LeaseMoneySection from={from} to={to} />,
    }} />
  );
}
