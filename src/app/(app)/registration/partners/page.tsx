import { FeaturePage } from "@/components/FeaturePage";
import Partners from "../_sections/Partners";
import { RegistrationHeading } from "../_sections/RegistrationLayout";

export const metadata = { title: "Suppliers & donors" };

export default async function Page({ searchParams }: { searchParams: Promise<{ tab?: string }> }) {
  const { tab } = await searchParams;
  return (
    <FeaturePage moduleSlug="registration" subSlug="partners" tab={tab} navigationInSection={["suppliers", "donors"]} sections={{
      suppliers: (navigation) => <RegistrationHeading title="Suppliers & donors" navigation={navigation}><Partners kind="supplier" /></RegistrationHeading>,
      donors: (navigation) => <RegistrationHeading title="Suppliers & donors" navigation={navigation}><Partners kind="donor" /></RegistrationHeading>,
    }} />
  );
}
