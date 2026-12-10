import { RegistrationHeading } from "../_sections/RegistrationLayout";
import { FeaturePage } from "@/components/FeaturePage";
import OrgUnits from "../_sections/OrgUnits";
import Governance from "../_sections/Governance";

export const metadata = { title: "Organisation" };

export default async function Page({ searchParams }: { searchParams: Promise<{ tab?: string }> }) {
  const { tab } = await searchParams;
  const section = (navigation: React.ReactNode, content: React.ReactNode) =>
    <RegistrationHeading title="Organisation" navigation={navigation}>{content}</RegistrationHeading>;
  return (
    <FeaturePage moduleSlug="registration" subSlug="organisation" tab={tab} navigationInSection={["units","governance"]} sections={{
      units: (navigation) => section(navigation, <OrgUnits />),
      governance: (navigation) => section(navigation, <Governance />),
    }} />
  );
}
