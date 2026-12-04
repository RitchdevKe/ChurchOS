import { FeaturePage } from "@/components/FeaturePage";
import Access from "../_sections/Access";

export const metadata = { title: "Users & access" };

export default async function Page({ searchParams }: { searchParams: Promise<{ tab?: string }> }) {
  const { tab } = await searchParams;
  return (
    <FeaturePage moduleSlug="settings" subSlug="access" tab={tab} sections={{
      access: () => <Access />,
    }} />
  );
}
