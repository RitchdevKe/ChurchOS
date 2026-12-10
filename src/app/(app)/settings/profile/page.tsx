import { FeaturePage } from "@/components/FeaturePage";
import Profile from "../_sections/Profile";
import Branding from "../_sections/Branding";
import Locale from "../_sections/Locale";

export const metadata = { title: "Profile · Settings" };

export default async function Page({ searchParams }: { searchParams: Promise<{ tab?: string }> }) {
  const { tab } = await searchParams;
  return (
    <FeaturePage compact moduleSlug="settings" subSlug="profile" tab={tab} sections={{
      profile: () => <Profile />,
      branding: () => <Branding />,
      locale: () => <Locale />,
    }} />
  );
}
