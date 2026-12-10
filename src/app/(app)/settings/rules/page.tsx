import { FeaturePage } from "@/components/FeaturePage";
import Rules from "../_sections/Rules";

export const metadata = { title: "Rules & rates · Settings" };

export default async function Page({ searchParams }: { searchParams: Promise<{ tab?: string }> }) {
  const { tab } = await searchParams;
  return (
    <FeaturePage compact moduleSlug="settings" subSlug="rules" tab={tab} sections={{
      approvals: () => <Rules tab="approvals" />,
      statutory: () => <Rules tab="statutory" />,
      numbering: () => <Rules tab="numbering" />,
    }} />
  );
}
