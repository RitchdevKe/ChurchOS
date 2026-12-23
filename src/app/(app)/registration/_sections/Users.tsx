import { RegistrationForm } from "./RegistrationLayout";
import Link from "next/link";
import { requireContext } from "@/lib/auth/session";
import { withTenant } from "@/lib/db";
import { can, scopeFor } from "@/lib/rbac/authz";
import { ActionForm } from "@/components/ActionForm";
import { Badge, Card, Field, NoAccess, Table, Td, btnGhost, fmtDateTime } from "@/components/ui";
import { Select } from "../../fleet/_sections/fields";
import { inviteUser, reactivateUser, reissueInvitation, suspendUser, withdrawInvitation } from "../user-actions";

const STATUS_TONE: Record<string, "mint" | "amber" | "grey"> = { active: "mint", invited: "amber", suspended: "grey", disabled: "grey" };

export default async function UsersSection() {
  const ctx = await requireContext();
  if (!can(ctx.principal, "registration.user.view")) return <NoAccess />;
  const createScope = scopeFor(ctx.principal, "registration.user.create");
  const createIds = createScope === "all" ? null : [...createScope];
  const mayCreate = createScope === "all" || createScope.size > 0;
  const { rows, people } = await withTenant({ tenantId: ctx.tenant.id, userId: ctx.user.id }, async (tx) => ({
    rows: await tx<{ id: string; display_name: string; email: string; status: string; mfa: boolean; last_sign_in_at: Date | null;
      person: string | null; unit: string | null; roles: string | null; number: string | null; reg_id: string | null;
      link_expires: Date | null; invited_by: string | null }[]>`
      SELECT u.id, u.display_name, u.email, u.status, u.mfa_enrolled_at IS NOT NULL AS mfa, u.last_sign_in_at,
             pe.full_name AS person, pe.home_org_unit_id AS unit, r.number, r.id AS reg_id,
             (SELECT string_agg(ro.name, ', ' ORDER BY ro.name) FROM role_assignments ra JOIN roles ro ON ro.id = ra.role_id
               WHERE ra.user_id = u.id AND (ra.valid_to IS NULL OR ra.valid_to > now())) AS roles,
             i.expires_at AS link_expires, ib.display_name AS invited_by
        FROM users u
        LEFT JOIN persons pe ON pe.id = u.person_id
        LEFT JOIN registrations r ON r.kind = 'user' AND r.record_id = u.id
        LEFT JOIN user_invitations i ON i.user_id = u.id AND i.used_at IS NULL AND i.revoked_at IS NULL
        LEFT JOIN users ib ON ib.id = i.created_by
       ORDER BY u.status = 'active', u.display_name`,
    // Registered, active people without a login, in units where this user may invite.
    people: !mayCreate ? [] : await tx<{ id: string; name: string; email: string | null; unit: string }[]>`
      SELECT pe.id, concat_ws(' ', pe.title, pe.full_name) AS name, pe.email, o.name AS unit
        FROM persons pe JOIN org_units o ON o.id = pe.home_org_unit_id
       WHERE pe.status = 'active' AND NOT EXISTS (SELECT 1 FROM users u WHERE u.person_id = pe.id)
         AND (${createIds}::uuid[] IS NULL OR pe.home_org_unit_id = ANY(${createIds}::uuid[]))
       ORDER BY pe.full_name`,
  }));
  const manages = (unit: string | null) => createScope === "all" || (!!unit && createScope.has(unit));
  const now = Date.now();

  return (
    <>
      <div className="grid gap-5 xl:grid-cols-[1fr_22rem]">
        <Card title={`Logins (${rows.length})`}>
          <Table head={["Login", "Person", "Roles", "MFA", "Status", "Last sign-in", ""]}>
            {rows.map((r) => (
              <tr key={r.id}>
                <Td className="font-semibold text-ocean">{r.display_name}<div className="text-xs font-normal text-ink/60">{r.email}</div>
                  {r.reg_id && <Link href={`/registration/registry/${r.reg_id}`} className="font-mono text-[11px] text-ocean underline">{r.number}</Link>}</Td>
                <Td>{r.person ?? <Badge tone="amber">no person linked</Badge>}</Td>
                <Td className="text-xs">{r.roles ?? <span className="text-ink/50">none yet</span>}</Td>
                <Td>{r.mfa ? <Badge tone="mint">enrolled</Badge> : <Badge tone="grey">not enrolled</Badge>}</Td>
                <Td><Badge tone={STATUS_TONE[r.status] ?? "grey"}>{r.status}</Badge>
                  {r.status === "invited" && <div className="mt-1 text-[11px] text-ink/60">
                    {r.link_expires ? (new Date(r.link_expires).getTime() > now ? `Link valid to ${fmtDateTime(r.link_expires, ctx.tenant.timezone)}` : "Link expired")
                      : "No open link"}{r.invited_by && <> · by {r.invited_by}</>}</div>}</Td>
                <Td className="text-xs">{fmtDateTime(r.last_sign_in_at, ctx.tenant.timezone)}</Td>
                <Td>{manages(r.unit) && r.id !== ctx.user.id && <ManageLogin id={r.id} status={r.status} hasLink={!!r.link_expires} />}</Td>
              </tr>
            ))}
          </Table>
        </Card>
        {mayCreate && (
          <RegistrationForm title="Invite a person">
            {/* The form stays mounted even when nobody is left to invite, so the one-time link it shows is not lost on refresh. */}
            {<ActionForm action={inviteUser} submitLabel="Create login and link" className="space-y-3">
                  {people.length === 0 && <p className="text-sm text-ink/70">Everyone registered in your units already has a login. Register the person first under the People tab.</p>}
                  <Select label="Person" name="personId" id="iv-person" required placeholder="Choose..."
                    options={people.map((p) => ({ value: p.id, label: `${p.name} (${p.unit})${p.email ? ` · ${p.email}` : ""}` }))} />
                  <Field label="Email to sign in with" name="email" id="iv-email" type="email" required
                    hint="Must be unique: one login per email across Church OS." />
                  <Field label="Display name (optional)" name="displayName" id="iv-name" maxLength={120} hint="Defaults to the person's title and name." />
                </ActionForm>}
          </RegistrationForm>
        )}
      </div>
    </>
  );
}

function ManageLogin({ id, status, hasLink }: { id: string; status: string; hasLink: boolean }) {
  return (
    <details className="text-xs">
      <summary className="cursor-pointer font-bold text-ocean">Manage</summary>
      <div className="mt-2 w-64 space-y-3">
        {status === "invited" && <>
          <ActionForm action={reissueInvitation.bind(null, id)} submitLabel={hasLink ? "New link (old stops working)" : "New link"} submitClassName={btnGhost} />
          {hasLink && <ActionForm action={withdrawInvitation.bind(null, id)} submitLabel="Withdraw link" submitClassName={btnGhost} confirm="Withdraw this link? It will stop working at once." />}
        </>}
        {status === "active" && (
          <ActionForm action={suspendUser.bind(null, id)} submitLabel="Suspend login" submitClassName={btnGhost} confirm="Suspend this login? It is signed out at once.">
            <Field label="Reason" name="reason" id={`sus-${id}`} required minLength={5} maxLength={300} />
          </ActionForm>
        )}
        {status === "suspended" && (
          <ActionForm action={reactivateUser.bind(null, id)} submitLabel="Reactivate login" submitClassName={btnGhost}>
            <Field label="Reason" name="reason" id={`rea-${id}`} required minLength={5} maxLength={300} />
          </ActionForm>
        )}
      </div>
    </details>
  );
}
