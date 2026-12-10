import { CalendarClock, CheckCircle2, History, Hourglass } from "lucide-react";
import { requireContext } from "@/lib/auth/session";
import { withTenant } from "@/lib/db";
import { can } from "@/lib/rbac/authz";
import { bpToPercent, minorToMoney } from "@/lib/settings/guards";
import {
  NUMBERED_DOCUMENTS, POLICY_TABS, STATUTORY_CODES, THRESHOLD_DOCUMENTS, numberingPreview,
  type NumberingParams, type PolicyKind, type StatutoryParams, type ThresholdParams,
} from "@/lib/policy";
import { ActionForm } from "@/components/ActionForm";
import { Badge, Card, Field, NoAccess, Table, Td, btnDanger, btnMint, fmtDate, fmtDateTime, inputCls, labelCls } from "@/components/ui";
import { decidePolicy, draftPolicy, withdrawPolicy } from "../policy-actions";

type Rule = {
  id: string; kind: PolicyKind; code: string; name: string; version: number; params: unknown; valid_from: string; valid_to: string | null;
  status: "draft" | "approved" | "rejected" | "withdrawn"; source_reference: string | null; notes: string | null;
  created_by: string; creator: string; decider: string | null; created_at: Date; decided_at: Date | null; decision_note: string | null;
};

export default async function RulesSection({ tab }: { tab: string }) {
  const ctx = await requireContext();
  if (!can(ctx.principal, "settings.policy.view")) return <NoAccess />;
  const cfg = POLICY_TABS[tab] ?? POLICY_TABS.approvals;
  const canDraft = can(ctx.principal, "settings.policy.configure");
  const canApprove = can(ctx.principal, "settings.policy.approve");
  const { rules, roles } = await withTenant({ tenantId: ctx.tenant.id, userId: ctx.user.id }, async (tx) => ({
    rules: await tx<Rule[]>`
      SELECT p.id, p.kind, p.code, p.name, p.version, p.params, p.valid_from::text, p.valid_to::text, p.status, p.source_reference, p.notes,
             p.created_by, c.display_name AS creator, d.display_name AS decider, p.created_at, p.decided_at, p.decision_note
        FROM policy_rules p JOIN users c ON c.id = p.created_by LEFT JOIN users d ON d.id = p.decided_by
       WHERE p.kind = ${cfg.kind} ORDER BY p.code, p.version DESC`,
    roles: await tx<{ code: string; name: string }[]>`SELECT code, name FROM roles ORDER BY name`,
  }));
  const roleName = Object.fromEntries(roles.map((r) => [r.code, r.name]));
  const today = new Intl.DateTimeFormat("en-CA", { timeZone: ctx.tenant.timezone }).format(new Date());
  const approved = rules.filter((r) => r.status === "approved");
  const inForce = approved.filter((r) => r.valid_from <= today && (!r.valid_to || r.valid_to > today));
  const scheduled = approved.filter((r) => r.valid_from > today);
  const drafts = rules.filter((r) => r.status === "draft");
  const cur = ctx.tenant.baseCurrency;

  return (
    <div className="space-y-5">
      <p className="max-w-3xl text-sm text-ink/70">{cfg.intro}</p>
      <p className="text-sm text-ink/70">{cfg.kind === "numbering"
        ? "Journals use the approved prefix and sequence length. Journal sequences restart each calendar year in each set of books, without a unit code."
        : "Approved versions are available for reference. Workflow approvals and payroll calculations use their own configuration."}</p>

      <div className="grid gap-4 sm:grid-cols-3">
        <Tile icon={<CheckCircle2 className="h-5 w-5" />} label="In force today" value={inForce.length} />
        <Tile icon={<CalendarClock className="h-5 w-5" />} label="Scheduled" value={scheduled.length} />
        <Tile icon={<Hourglass className="h-5 w-5" />} label="Awaiting approval" value={drafts.length} warn={drafts.length > 0} />
      </div>

      {drafts.length > 0 && (
        <Card title="Awaiting approval">
          <ul className="grid gap-3 lg:grid-cols-2">
            {drafts.map((r) => {
              const own = r.created_by === ctx.user.id;
              return (
                <li key={r.id} className="rounded-xl border-2 border-amber-200 bg-amber-50/60 p-4">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-bold text-ocean">{r.name}</span><Badge tone="amber">v{r.version} draft</Badge>
                    <span className="ml-auto text-xs text-ink/60">from {fmtDate(r.valid_from)}</span>
                  </div>
                  <div className="mt-2 text-sm"><Summary rule={r} roleName={roleName} cur={cur} /></div>
                  {r.source_reference && <p className="mt-2 text-xs text-ink/60">Source: {r.source_reference}</p>}
                  {r.notes && <p className="mt-1 text-xs text-ink/60">{r.notes}</p>}
                  <p className="mt-2 text-[11px] text-ink/50">Drafted by {r.creator} · {fmtDateTime(r.created_at, ctx.tenant.timezone)}</p>
                  <div className="mt-3 flex flex-wrap items-end gap-2">
                    {canApprove && !own && (
                      <>
                        <ActionForm action={decidePolicy.bind(null, r.id, "approve")} submitLabel="Approve" submitClassName={btnMint}
                          confirm={`Approve ${r.name} v${r.version}, effective ${r.valid_from}?`} />
                        <ActionForm action={decidePolicy.bind(null, r.id, "reject")} submitLabel="Reject" submitClassName={btnDanger} className="flex items-center gap-2">
                          <input name="note" aria-label="Reason for rejection" placeholder="Reason (optional)" className={`${inputCls} h-8 w-44 py-1 text-xs`} />
                        </ActionForm>
                      </>
                    )}
                    {own && <ActionForm action={withdrawPolicy.bind(null, r.id)} submitLabel="Withdraw my draft" submitClassName={btnDanger} />}
                    {own && <span className="text-xs text-ink/60">You drafted this, so someone else must approve it.</span>}
                    {!own && !canApprove && <span className="text-xs text-ink/60">Waiting for an approver.</span>}
                  </div>
                </li>
              );
            })}
          </ul>
        </Card>
      )}

      <Card title="In force and scheduled">
        <Table head={["Item", "Version", "Rule", "Effective", "Approved by"]} empty="Nothing approved yet. Draft the first version below.">
          {[...inForce, ...scheduled].map((r) => (
            <tr key={r.id}>
              <Td className="font-semibold text-ocean">{r.name}<div className="font-mono text-[11px] font-normal text-ink/50">{r.code}</div></Td>
              <Td><Badge tone={r.valid_from > today ? "amber" : "mint"}>v{r.version}{r.valid_from > today ? " · scheduled" : ""}</Badge></Td>
              <Td className="text-sm"><Summary rule={r} roleName={roleName} cur={cur} />{r.source_reference && <div className="mt-1 text-[11px] text-ink/50">Source: {r.source_reference}</div>}</Td>
              <Td className="whitespace-nowrap text-xs">{fmtDate(r.valid_from)} {r.valid_to ? `to ${fmtDate(r.valid_to)}` : "onwards"}</Td>
              <Td className="text-xs">{r.decider}<div className="text-ink/50">drafted by {r.creator}</div></Td>
            </tr>
          ))}
        </Table>
      </Card>

      <details className="group rounded-2xl border border-ice-200 bg-white p-5 shadow-sm">
        <summary className="flex cursor-pointer items-center gap-2 text-sm font-extrabold uppercase tracking-wider text-ocean">
          <History className="h-4 w-4" />Version history ({rules.length})
        </summary>
        <div className="mt-4">
          <Table head={["Item", "Version", "Status", "Effective", "Drafted", "Decided"]}>
            {rules.map((r) => (
              <tr key={r.id}>
                <Td className="font-semibold text-ocean">{r.name}</Td><Td>v{r.version}</Td>
                <Td><Badge tone={r.status === "approved" ? "mint" : r.status === "draft" ? "amber" : "grey"}>{r.status}</Badge></Td>
                <Td className="whitespace-nowrap text-xs">{fmtDate(r.valid_from)}{r.valid_to ? ` to ${fmtDate(r.valid_to)}` : ""}</Td>
                <Td className="text-xs">{r.creator}<div className="text-ink/50">{fmtDateTime(r.created_at, ctx.tenant.timezone)}</div></Td>
                <Td className="text-xs">{r.decider ?? "-"}{r.decided_at && <div className="text-ink/50">{fmtDateTime(r.decided_at, ctx.tenant.timezone)}</div>}{r.decision_note && <div className="italic text-ink/60">{r.decision_note}</div>}</Td>
              </tr>
            ))}
          </Table>
        </div>
      </details>

      {canDraft && (
        <Card title={`Draft a new version: ${cfg.title.toLowerCase()}`}>
          <ActionForm action={draftPolicy} submitLabel="Submit draft for approval" className="grid gap-4 md:grid-cols-2 xl:grid-cols-4">
            <input type="hidden" name="kind" value={cfg.kind} />
            <DraftFields kind={cfg.kind} roles={roles} cur={cur} />
            <Field label="Effective from" name="validFrom" type="date" required defaultValue={today} />
            <Field label={cfg.kind === "statutory_rate" ? "Legal source (required)" : "Source / authority"} name="sourceReference"
              required={cfg.kind === "statutory_rate"} placeholder={cfg.kind === "statutory_rate" ? "e.g. Finance Act 2025, s.12; Gazette Notice ..." : "e.g. Diocesan Finance Council minute 4/2026"}
              className="md:col-span-2" />
            <Field label="Notes" name="notes" className="md:col-span-2 xl:col-span-4" />
          </ActionForm>
          <p className="mt-3 text-xs text-ink/60">
            A draft changes nothing until a different person with approval rights approves it. Approving closes the previous version on the new
            effective date; earlier versions are kept for audit and for recalculating past periods.
          </p>
        </Card>
      )}
    </div>
  );
}

function Tile({ icon, label, value, warn }: { icon: React.ReactNode; label: string; value: number; warn?: boolean }) {
  return (
    <div className={`flex items-center gap-3 rounded-2xl border-2 bg-white p-4 shadow-sm ${warn ? "border-amber-300" : "border-ice-200"}`}>
      <span className={`grid h-11 w-11 place-items-center rounded-xl ${warn ? "bg-amber-100 text-amber-800" : "bg-ice text-ocean"}`}>{icon}</span>
      <div><div className="text-xs font-bold uppercase tracking-wider text-ocean/70">{label}</div><div className="text-2xl font-black tabular-nums text-ocean">{value}</div></div>
    </div>
  );
}

function Summary({ rule, roleName, cur }: { rule: Rule; roleName: Record<string, string>; cur: string }) {
  if (rule.kind === "approval_threshold") {
    const p = rule.params as ThresholdParams;
    return (
      <ol className="space-y-0.5">
        {p.bands.map((b, i) => (
          <li key={i}><span className="font-semibold">{b.up_to_minor ? `Up to ${minorToMoney(b.up_to_minor, cur)}` : "Above that"}</span>
            {" → "}{roleName[b.approver_role] ?? b.approver_role}{b.approvals === 2 ? " (2 approvers)" : ""}</li>
        ))}
      </ol>
    );
  }
  if (rule.kind === "statutory_rate") {
    const p = rule.params as StatutoryParams;
    if (p.method === "percent") {
      return <span>Employee {bpToPercent(p.employee_bp)} · Employer {bpToPercent(p.employer_bp)}
        {p.floor_minor ? ` · min ${minorToMoney(p.floor_minor, cur)}` : ""}{p.cap_minor ? ` · cap ${minorToMoney(p.cap_minor, cur)}` : ""}</span>;
    }
    return (
      <ol className="space-y-0.5">
        {p.bands.map((b, i) => <li key={i}>{minorToMoney(b.from_minor, cur)} {b.to_minor ? `to ${minorToMoney(b.to_minor, cur)}` : "and above"}: <strong>{bpToPercent(b.rate_bp)}</strong></li>)}
      </ol>
    );
  }
  const p = rule.params as NumberingParams;
  return <span><code className="rounded bg-ice px-1.5 py-0.5 font-mono text-xs text-ocean">{numberingPreview(p)}</code> · restarts {p.reset === "yearly" ? "every year" : "never"}{p.include_unit_code ? " · includes unit code" : ""}</span>;
}

function Select({ label, name, options, className, defaultValue }: { label: string; name: string; options: { v: string; l: string }[]; className?: string; defaultValue?: string }) {
  return (
    <div className={className}>
      <label className={labelCls} htmlFor={name}>{label}</label>
      <select id={name} name={name} className={inputCls} defaultValue={defaultValue ?? ""}>
        {defaultValue === undefined && <option value="">Choose...</option>}
        {options.map((o) => <option key={o.v} value={o.v}>{o.l}</option>)}
      </select>
    </div>
  );
}

function DraftFields({ kind, roles, cur }: { kind: PolicyKind; roles: { code: string; name: string }[]; cur: string }) {
  if (kind === "approval_threshold") {
    return (
      <>
        <Select label="Document" name="code" className="md:col-span-2" options={THRESHOLD_DOCUMENTS.map((d) => ({ v: d.code, l: d.label }))} />
        <div className="hidden xl:block xl:col-span-2" />
        <fieldset className="rounded-xl border border-ice-200 p-3 md:col-span-2 xl:col-span-4">
          <legend className="px-1 text-xs font-bold uppercase tracking-wider text-ocean/80">Bands, lowest first. Leave the last band&apos;s limit blank.</legend>
          <div className="grid gap-2">
            {[0, 1, 2, 3, 4].map((i) => (
              <div key={i} className="grid items-center gap-2 sm:grid-cols-[auto_1fr_1.4fr_auto]">
                <span className="text-xs font-bold text-ink/50">Band {i + 1}</span>
                <input name={`band${i}_upto`} aria-label={`Band ${i + 1} - Upper limit`} placeholder={`Up to (${cur}), blank = no limit`} inputMode="decimal" className={inputCls} />
                <select name={`band${i}_role`} aria-label={`Band ${i + 1} - Approver role`} className={inputCls} defaultValue="">
                  <option value="">{i === 0 ? "Approver role..." : "(unused)"}</option>
                  {roles.map((r) => <option key={r.code} value={r.code}>{r.name}</option>)}
                </select>
                <select name={`band${i}_approvals`} aria-label={`Band ${i + 1} - Approvals required`} className={inputCls} defaultValue="1">
                  <option value="1">1 approver</option><option value="2">2 approvers</option>
                </select>
              </div>
            ))}
          </div>
        </fieldset>
      </>
    );
  }
  if (kind === "statutory_rate") {
    return (
      <>
        <Select label="Deduction" name="code" options={STATUTORY_CODES.map((d) => ({ v: d.code, l: d.label }))} />
        <Select label="Method" name="rateMethod" defaultValue="percent" options={[{ v: "percent", l: "Percentage of pay" }, { v: "banded", l: "Bands (e.g. PAYE)" }]} />
        <div className="hidden xl:block xl:col-span-2" />
        <fieldset className="grid gap-3 rounded-xl border border-ice-200 p-3 sm:grid-cols-2 md:col-span-2 xl:col-span-4 xl:grid-cols-4">
          <legend className="px-1 text-xs font-bold uppercase tracking-wider text-ocean/80">If percentage</legend>
          <Field label="Employee rate (%)" name="employee" inputMode="decimal" placeholder="e.g. 2.75" />
          <Field label="Employer rate (%)" name="employer" inputMode="decimal" placeholder="0 if none" />
          <Field label={`Minimum (${cur})`} name="floor" inputMode="decimal" placeholder="Optional" />
          <Field label={`Cap (${cur})`} name="cap" inputMode="decimal" placeholder="Optional" />
        </fieldset>
        <fieldset className="rounded-xl border border-ice-200 p-3 md:col-span-2 xl:col-span-4">
          <legend className="px-1 text-xs font-bold uppercase tracking-wider text-ocean/80">If bands: each band starts where the previous one ends; leave the last upper bound blank</legend>
          <div className="grid gap-2">
            {[0, 1, 2, 3, 4, 5].map((i) => (
              <div key={i} className="grid items-center gap-2 sm:grid-cols-[auto_1fr_1fr_1fr]">
                <span className="text-xs font-bold text-ink/50">Band {i + 1}</span>
                <input name={`sband${i}_from`} aria-label={`Band ${i + 1} - Lower bound`} placeholder={`From (${cur})`} inputMode="decimal" className={inputCls} />
                <input name={`sband${i}_to`} aria-label={`Band ${i + 1} - Upper bound`} placeholder={`To (${cur}), blank = above`} inputMode="decimal" className={inputCls} />
                <input name={`sband${i}_rate`} aria-label={`Band ${i + 1} - Rate (%)`} placeholder="Rate %" inputMode="decimal" className={inputCls} />
              </div>
            ))}
          </div>
        </fieldset>
      </>
    );
  }
  return (
    <>
      <Select label="Document" name="code" options={NUMBERED_DOCUMENTS.map((d) => ({ v: d.code, l: d.label }))} />
      <Field label="Prefix" name="prefix" required maxLength={8} placeholder="e.g. RCT" className="font-mono" />
      <Field label="Sequence digits" name="padding" type="number" min={3} max={8} defaultValue={5} />
      <Select label="Restart numbering" name="restart" defaultValue="yearly" options={[{ v: "yearly", l: "Every financial year" }, { v: "never", l: "Never" }]} />
      <label className="flex items-center gap-2 text-sm font-semibold text-ocean md:col-span-2">
        <input type="checkbox" name="includeUnit" className="h-4 w-4 accent-ocean" defaultChecked /> Include the parish or unit code
      </label>
    </>
  );
}

