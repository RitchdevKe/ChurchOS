import { FeaturePage } from "@/components/FeaturePage";
import Widgets from "../_sections/Widgets";

export const metadata = { title: "Widgets · Settings" };

export default async function Page({ searchParams }: { searchParams: Promise<{ tab?: string; role?: string; category?: string; q?: string | string[] }> }) {
  const sp = await searchParams;
  return (
    <FeaturePage compact moduleSlug="settings" subSlug="widgets" tab={sp.tab} sections={{
      widgets: () => <Widgets role={sp.role} category={sp.category} q={Array.isArray(sp.q) ? sp.q[0] : sp.q} />,
    }} />
  );
}
