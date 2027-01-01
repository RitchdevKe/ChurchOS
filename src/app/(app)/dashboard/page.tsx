import { FeaturePage } from "@/components/FeaturePage";
import Overview from "./_sections/Overview";
import Kpis from "./_sections/Kpis";
import { kpiTabs } from "@/lib/dashboard-kpis";

export const metadata = { title: "Overview · Dashboard" };

export default async function Page({ searchParams }: { searchParams: Promise<{ tab?: string }> }) {
  const { tab } = await searchParams;
  return <FeaturePage moduleSlug="dashboard" subSlug="" tab={tab} navigationInSection={["overview", kpiTabs.financial, kpiTabs.operational]}
    sections={{
      overview: (navigation) => <Overview navigation={navigation} />,
      [kpiTabs.financial]: (navigation) => <Kpis group="financial" navigation={navigation} />,
      [kpiTabs.operational]: (navigation) => <Kpis group="operational" navigation={navigation} />,
    }} />;
}
