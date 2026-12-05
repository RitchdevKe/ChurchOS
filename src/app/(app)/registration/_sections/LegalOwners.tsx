import Link from "next/link";
import { requireContext } from "@/lib/auth/session";
import { withTenant } from "@/lib/db";
import { can } from "@/lib/rbac/authz";
import { ActionForm } from "@/components/ActionForm";
import { Badge, Card, Field, NoAccess, SectionIntro, Table, Td } from "@/components/ui";
import { Select } from "../../fleet/_sections/fields";
import { registerLegalEntity } from "../registry-actions";

const KIND: Record<string, string> = {
  public_juridic_person: "Public juridic person", registered_trustees: "Registered trustees", company: "Company",
  religious_institute: "Religious institute", society: "Society", other: "Other",
};

export default async function LegalEntitiesSection() {
  const ctx = await requireContext();
  if (!can(ctx.principal, "registration.legal_entity.view")) return <NoAccess />;
  const rows = await withTenant({ tenantId: ctx.tenant.id, userId: ctx.user.id }, (tx) =>
    tx<{ name: string; kind: string; registration_ref: string | null; canonical_ref: string | null; notes: string | null; status: string;
      number: string | null; reg_id: string | null; owns: number }[]>`
      SELECT l.name, l.kind, l.registration_ref, l.canonical_ref, l.notes, l.status, r.number, r.id AS reg_id,
             ((SELECT count(*) FROM vehicles v WHERE v.legal_owner_id = l.id) + (SELECT count(*) FROM properties p WHERE p.legal_owner_id = l.id)
              + (SELECT count(*) FROM institutions i WHERE i.owner_legal_entity_id = l.id))::int AS owns
        FROM legal_entities l LEFT JOIN registrations r ON r.kind = 'legal_entity' AND r.record_id = l.id
       ORDER BY l.name`);
  const canCreate = can(ctx.principal, "registration.legal_entity.create");
  return (
    <>
      <SectionIntro text="Who legally or canonically owns property and funds. Kept separate from the org chart and from financial entities: reporting to the Diocese does not make the Diocese the owner." />
      <div className={`grid gap-5 ${canCreate ? "xl:grid-cols-[1fr_22rem]" : ""}`}>
        <Card>
          <Table head={["Number", "Owner", "Kind", "Civil registration", "Canonical reference", "Owns", "Status"]}>
            {rows.map((r, i) => (
              <tr key={i}>
                <Td>{r.reg_id ? <Link href={`/registration/registry/${r.reg_id}`} className="font-mono text-xs font-bold text-ocean underline">{r.number}</Link> : "-"}</Td>
                <Td className="font-semibold text-ocean">{r.name}{r.notes && <div className="text-xs font-normal text-ink/60">{r.notes}</div>}</Td>
                <Td>{KIND[r.kind] ?? r.kind}</Td><Td>{r.registration_ref ?? "-"}</Td><Td>{r.canonical_ref ?? "-"}</Td>
                <Td className="tabular-nums">{r.owns}</Td>
                <Td><Badge tone={r.status === "active" ? "mint" : "grey"}>{r.status}</Badge></Td>
              </tr>
            ))}
          </Table>
        </Card>
        {canCreate && (
          <Card title="Register a legal owner">
            <ActionForm action={registerLegalEntity} submitLabel="Register" className="space-y-3">
              <Field label="Legal name" name="name" id="le-name" required minLength={3} maxLength={160} placeholder="e.g. Registered Trustees of ..." />
              <Select label="Kind" name="kind" id="le-kind" defaultValue="registered_trustees" options={Object.entries(KIND).map(([value, label]) => ({ value, label }))} />
              <Field label="Civil registration (optional)" name="registrationRef" id="le-reg" maxLength={80} placeholder="e.g. Perpetual Succession Cert. No." />
              <Field label="Canonical reference (optional)" name="canonicalRef" id="le-can" maxLength={120} placeholder="e.g. Decree of erection" />
              <Field label="Notes (optional)" name="notes" id="le-notes" maxLength={500} />
            </ActionForm>
          </Card>
        )}
      </div>
    </>
  );
}
