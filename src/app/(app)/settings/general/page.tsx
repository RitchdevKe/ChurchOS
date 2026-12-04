import { FeaturePage } from "@/components/FeaturePage";
import General from "../_sections/General";

export const metadata = { title: "General settings" };

export default async function Page({ searchParams }: { searchParams: Promise<{ tab?: string }> }) {
  const { tab } = await searchParams;
  return (
    <FeaturePage moduleSlug="settings" subSlug="general" tab={tab} sections={{
      general: () => <General />,
    }} />
  );
}
