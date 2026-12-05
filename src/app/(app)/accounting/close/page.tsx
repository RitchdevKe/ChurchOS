import { FeaturePage } from "@/components/FeaturePage";
import { PeriodsSection } from "../_sections/Periods";

export const metadata = { title: "Close & statements · Accounting" };

export default async function Page({ searchParams }: { searchParams: Promise<{ tab?: string; fe?: string }> }) {
  const { tab, fe } = await searchParams;
  return (
    <FeaturePage moduleSlug="accounting" subSlug="close" tab={tab} keep={{ fe }} sections={{
      periods: () => <PeriodsSection fe={fe} />,
    }} />
  );
}
