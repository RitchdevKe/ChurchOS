import { requireContext } from "@/lib/auth/session";
import { withTenant } from "@/lib/db";
import { can } from "@/lib/rbac/authz";
import { Badge, Card, NoAccess, SectionIntro, Table, Td } from "@/components/ui";


export default async function LegalEntitiesSection() {
  const ctx = await requireContext();
  if (!can(ctx.principal, "registration.legal_entity.view")) return <NoAccess />;
  const rows = await withTenant({ tenantId: ctx.tenant.id, userId: ctx.user.id }, (tx) =>
    tx<{ name: string; kind: string; registration_ref: string | null; canonical_ref: string | null; notes: string | null; status: string }[]>`
      SELECT name, kind, registration_ref, canonical_ref, notes, status FROM legal_entities ORDER BY name`);
  return (
    <>
      <SectionIntro text="Who legally or canonically owns property and funds. Kept separate from the org chart and from financial entities: reporting to the Diocese does not make the Diocese the owner." />
      <Card>
        <Table head={["Owner", "Kind", "Civil registration", "Canonical reference", "Status"]}>
          {rows.map((r, i) => (
            <tr key={i}>
              <Td className="font-semibold text-ocean">{r.name}{r.notes && <div className="text-xs font-normal text-ink/60">{r.notes}</div>}</Td>
              <Td>{r.kind.replace(/_/g, " ")}</Td><Td>{r.registration_ref ?? "-"}</Td><Td>{r.canonical_ref ?? "-"}</Td>
              <Td><Badge tone={r.status === "active" ? "mint" : "grey"}>{r.status}</Badge></Td>
            </tr>
          ))}
        </Table>
      </Card>
    </>
  );
}
