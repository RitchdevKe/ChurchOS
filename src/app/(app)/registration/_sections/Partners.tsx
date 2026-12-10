import Link from "next/link";
import { ActionForm } from "@/components/ActionForm";
import { Badge, Card, NoAccess, Table, Td, inputCls, labelCls } from "@/components/ui";
import { requireContext } from "@/lib/auth/session";
import { withTenant } from "@/lib/db";
import { can } from "@/lib/rbac/authz";
import { partnerSubjects, type PartnerKind } from "@/lib/registration-registers";
import { registerPartner } from "../register-actions";
import { RegistrationForm } from "./RegistrationLayout";

export default async function Partners({ kind }: { kind: PartnerKind }) {
  const ctx = await requireContext();
  if (!can(ctx.principal, "registration.partner.view")) return <NoAccess />;
  const { people, partners } = await withTenant({ tenantId: ctx.tenant.id, userId: ctx.user.id }, async (tx) => ({
    people: await partnerSubjects(tx),
    partners: await tx<{ id: string; source_id: string; owner: string; purpose: string }[]>`
      SELECT p.id, coalesce(p.person_id, p.legal_entity_id) AS source_id, u.display_name AS owner, p.purpose
        FROM registration_partners p JOIN users u ON u.id = p.owner_id WHERE p.kind = ${kind}`,
  }));
  const bySource = new Map(partners.map((p) => [p.source_id, p]));
  const visible = people.filter((r) => {
    const target = { orgUnitId: r.owner_org_unit_id };
    return can(ctx.principal, "registration.partner.view", target) && can(ctx.principal, `registration.${r.kind}.view`, target);
  });
  const registered = visible.filter((r) => bySource.has(r.record_id));
  const creatable = visible.filter((r) => r.status === "active" && !bySource.has(r.record_id) &&
    can(ctx.principal, "registration.partner.create", { orgUnitId: r.owner_org_unit_id }));
  const title = kind === "supplier" ? "Supplier" : "Donor";
  return (
    <div className={`grid items-start gap-5 ${creatable.length ? "xl:grid-cols-[minmax(0,1fr)_22rem]" : ""}`}>
      <Card title={`${title} register`} className="order-last min-w-0 xl:order-first">
        <Table head={[title, "Owning unit", kind === "supplier" ? "Goods or services" : "Donation purpose", "Owner"]} empty={`No ${kind}s in your scope.`}>
          {registered.map((r) => {
            const p = bySource.get(r.record_id);
            if (!p) return null;
            return <tr key={p.id}>
              <Td>
                {can(ctx.principal, "registration.registry.view", { orgUnitId: r.owner_org_unit_id }) ? <Link className="block font-semibold text-ocean underline" href={`/registration/registry/${r.id}`}>{r.name}</Link> : r.name}
                <div className="mt-1"><Badge tone="grey">{r.kind === "person" ? "Person" : "Legal entity"}</Badge></div>
              </Td>
              <Td>{r.unit}</Td><Td>{p.purpose}</Td><Td>{p.owner}</Td>
            </tr>;
          })}
        </Table>
        {can(ctx.principal, "registration.partner.create") && !creatable.length &&
          <p className="mt-3 text-sm text-ink/70">Register a person or legal entity first to add them as a {kind}.</p>}
      </Card>
      {creatable.length > 0 && (
        <RegistrationForm title={`Register a ${kind}`}>
          <ActionForm action={registerPartner.bind(null, kind)} submitLabel={`Register ${kind}`}>
            <div><label className={labelCls} htmlFor="subject">Registered person or legal entity</label>
              <select id="subject" name="subject" className={inputCls} required defaultValue="">
                <option value="" disabled>Select a registration</option>
                {creatable.map((r) => <option key={r.id} value={r.id}>{r.name} · {r.unit}</option>)}
              </select></div>
            <div><label className={labelCls} htmlFor="purpose">{kind === "supplier" ? "Goods or services" : "Donation purpose"}</label>
              <input id="purpose" name="purpose" className={inputCls} required minLength={2} maxLength={200} /></div>
            <p className="text-sm text-ink/70">Owner <strong>{ctx.user.displayName}</strong></p>
          </ActionForm>
        </RegistrationForm>
      )}
    </div>
  );
}
