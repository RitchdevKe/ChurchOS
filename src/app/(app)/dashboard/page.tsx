import { redirect } from "next/navigation";
import { requireContext } from "@/lib/auth/session";
import { can } from "@/lib/rbac/authz";
import { dashboardView } from "@/lib/dashboard-overview";
import { FeaturePage } from "@/components/FeaturePage";
import Overview from "./_sections/Overview";
import Kpis from "./_sections/Kpis";
import { kpiTabs } from "@/lib/dashboard-kpis";

export const metadata = { title: "Overview · Dashboard" };

/** Where everyone lands after signing in; people without the Dashboard go to Quick stats instead. */
export default async function Page({ searchParams }: { searchParams: Promise<{ tab?: string }> }) {
  const { tab } = await searchParams;
  if (!can((await requireContext()).principal, dashboardView)) redirect("/home");
  return <FeaturePage moduleSlug="dashboard" subSlug="" tab={tab} navigationInSection={["overview", kpiTabs.financial, kpiTabs.operational]}
    sections={{
      overview: (navigation) => <Overview navigation={navigation} />,
      [kpiTabs.financial]: (navigation) => <Kpis group="financial" navigation={navigation} />,
      [kpiTabs.operational]: (navigation) => <Kpis group="operational" navigation={navigation} />,
    }} />;
}
