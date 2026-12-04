import { InstitutionDetail } from "../../_sections/InstitutionDetail";

export const metadata = { title: "Health facilities · Assets" };

export default async function Page({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return <InstitutionDetail id={id} kind="health" />;
}
