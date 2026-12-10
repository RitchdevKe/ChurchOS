import { FeaturePage } from "@/components/FeaturePage";
import Integrations from "../_sections/Integrations";

export const metadata = { title: "Integrations · Settings" };

export default async function Page({ searchParams }: { searchParams: Promise<{ tab?: string }> }) {
  const { tab } = await searchParams;
  return (
    <FeaturePage compact moduleSlug="settings" subSlug="integrations" tab={tab} sections={{
      payments: () => <Integrations category="payments" />,
      messaging: () => <Integrations category="messaging" />,
      tracking: () => <Integrations category="tracking" />,
    }} />
  );
}
