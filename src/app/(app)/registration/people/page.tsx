import { FeaturePage } from "@/components/FeaturePage";
import Users from "../_sections/Users";

export const metadata = { title: "People & users" };

export default async function Page({ searchParams }: { searchParams: Promise<{ tab?: string }> }) {
  const { tab } = await searchParams;
  return (
    <FeaturePage moduleSlug="registration" subSlug="people" tab={tab} sections={{
      users: () => <Users />,
    }} />
  );
}
