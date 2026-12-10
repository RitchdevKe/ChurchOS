import { FeaturePage } from "@/components/FeaturePage";
import Overview from "./_sections/Overview";

export const metadata = { title: "Dashboard" };

export default async function Page({ searchParams }: { searchParams: Promise<{ tab?: string }> }) {
  const { tab } = await searchParams;
  return <FeaturePage moduleSlug="dashboard" subSlug="" tab={tab} navigationInSection="overview"
    sections={{ overview: (navigation) => <Overview navigation={navigation} /> }} />;
}
