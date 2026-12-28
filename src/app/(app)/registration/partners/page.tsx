import { FeaturePage } from "@/components/FeaturePage";
import Partners from "../_sections/Partners";
import { RegistrationHeading } from "../_sections/RegistrationLayout";

export const metadata = { title: "Outside organisations" };

export default async function Page({ searchParams }: { searchParams: Promise<{ tab?: string }> }) {
  const { tab } = await searchParams;
  return (
    <FeaturePage moduleSlug="registration" subSlug="partners" tab={tab} navigationInSection={["suppliers", "donors"]} sections={{
      suppliers: (navigation) => <RegistrationHeading title="Outside organisations" navigation={navigation}><Partners /></RegistrationHeading>,
      donors: (navigation) => <RegistrationHeading title="Outside organisations" navigation={navigation}><Partners donors /></RegistrationHeading>,
    }} />
  );
}
