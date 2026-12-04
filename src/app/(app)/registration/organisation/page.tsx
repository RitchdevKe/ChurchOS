import { FeaturePage } from "@/components/FeaturePage";
import OrgUnits from "../_sections/OrgUnits";
import Governance from "../_sections/Governance";

export const metadata = { title: "Organisation" };

export default async function Page({ searchParams }: { searchParams: Promise<{ tab?: string }> }) {
  const { tab } = await searchParams;
  return (
    <FeaturePage moduleSlug="registration" subSlug="organisation" tab={tab} sections={{
      units: () => <OrgUnits />,
      governance: () => <Governance />,
    }} />
  );
}
