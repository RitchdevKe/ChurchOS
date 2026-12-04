import { requireContext } from "@/lib/auth/session";
import { withTenant } from "@/lib/db";
import { can } from "@/lib/rbac/authz";
import { audit } from "@/lib/audit/log";
import { Badge, Card, NoAccess, SectionIntro, Table, Td, fmtDateTime } from "@/components/ui";


export default async function AuditSection() {
  const ctx = await requireContext();
  if (!can(ctx.principal, "settings.audit.view")) return <NoAccess />;
  const { events, chain } = await withTenant({ tenantId: ctx.tenant.id, userId: ctx.user.id }, async (tx) => {
    // Viewing the audit trail is itself a sensitive read.
    await audit(tx, { action: "settings.audit.view", entityType: "audit_events", actorUserId: ctx.user.id });
    const [chain] = await tx<{ checked: string; broken_id: string | null }[]>`SELECT * FROM verify_audit_chain()`;
    const events = await tx<{ id: string; occurred_at: Date; actor: string | null; action: string; entity_type: string; outcome: string; details: Record<string, unknown> }[]>`
      SELECT e.id, e.occurred_at, u.display_name AS actor, e.action, e.entity_type, e.outcome, e.details
        FROM audit_events e LEFT JOIN users u ON u.id = e.actor_user_id
       ORDER BY e.id DESC LIMIT 200`;
    return { events, chain };
  });
  return (
    <>
      <SectionIntro text="Append-only and hash-chained: events cannot be edited or deleted, and any tampering breaks the chain." actions={chain.broken_id
          ? <Badge tone="amber">Chain broken at event #{chain.broken_id}</Badge>
          : <Badge tone="mint">Chain intact · {chain.checked} events verified</Badge>} />
      <Card>
        <Table head={["#", "When", "Who", "Action", "Outcome", "Details"]}>
          {events.map((e) => (
            <tr key={e.id}>
              <Td className="tabular-nums text-ink/50">{e.id}</Td>
              <Td className="whitespace-nowrap text-xs">{fmtDateTime(e.occurred_at, ctx.tenant.timezone)}</Td>
              <Td>{e.actor ?? "system"}</Td>
              <Td className="font-mono text-xs">{e.action}</Td>
              <Td><Badge tone={e.outcome === "success" ? "mint" : "amber"}>{e.outcome}</Badge></Td>
              <Td className="max-w-md truncate font-mono text-[11px] text-ink/60">{JSON.stringify(e.details)}</Td>
            </tr>
          ))}
        </Table>
      </Card>
    </>
  );
}
