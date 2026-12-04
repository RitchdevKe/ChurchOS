import { FeaturePage } from "@/components/FeaturePage";
import RoleMatrix from "../_sections/RoleMatrix";
import Assignments from "../_sections/Assignments";
import Delegations from "../_sections/Delegations";
import Security from "../_sections/Security";

export const metadata = { title: "Roles · Settings" };

export default async function Page({ searchParams }: { searchParams: Promise<{ tab?: string; q?: string; show?: string }> }) {
  const { tab, q, show } = await searchParams;
  return (
    <FeaturePage moduleSlug="settings" subSlug="roles" tab={tab} sections={{
      matrix: () => <RoleMatrix q={q} />,
      assignments: () => <Assignments show={show} />,
      delegations: () => <Delegations />,
      security: () => <Security />,
    }} />
  );
}
