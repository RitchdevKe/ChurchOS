import { notFound } from "next/navigation";
import { requireContext } from "@/lib/auth/session";
import { withTenant } from "@/lib/db";
import { holders } from "@/lib/notifications";
import { kes } from "@/lib/fleet/catalog";
import { RECOMMENDATIONS, SERVICE, SERVICE_STATUS, departments, listService, serviceActions, serviceEvents, type ServiceEvent, type ServiceRow } from "@/lib/requests/service";
import { ActionForm } from "@/components/ActionForm";
import { Badge, Card, Field, PageHeader, btnDanger, btnGhost, btnPrimary, fmtDate, fmtDateTime, inputCls, labelCls } from "@/components/ui";
import { Select, opts } from "../../../fleet/_sections/fields";
import { addNote, appraiseRequest, approveRequest, assignRequest, referRequest, rejectRequest, returnRequest, startReview, withdrawRequest } from "../../actions";

export const metadata = { title: "Service request" };

const Area = ({ id, label, name = "note", required, rows = 3 }: { id: string; label: string; name?: string; required?: boolean; rows?: number }) => (
  <div><label className={labelCls} htmlFor={id}>{label}</label><textarea id={id} name={name} required={required} minLength={required ? 3 : undefined} maxLength={3000} rows={rows} className={inputCls} /></div>
);
const full = (cls: string) => `${cls} w-full min-h-11`;

function describe(e: ServiceEvent) {
  switch (e.kind) {
    case "created": return `Sent to ${e.to_unit}`;
    case "assigned": return `Assigned to ${e.to_user}`;
    case "referred": return `Passed on to ${e.to_unit}`;
    case "review_started": return "Review started";
    case "note": return e.internal ? "Department note" : "Note";
    case "appraised": return "Appraisal";
    case "returned": return `Sent back to ${e.to_user}`;
    case "released": return "Needs someone new to handle it";
    default: return e.kind[0].toUpperCase() + e.kind.slice(1);
  }
}

/** Where the request is: received, pending, under review, then the decision. */
function Steps({ r }: { r: ServiceRow }) {
  const at = ["received", "pending", "under_review"].indexOf(r.status);
  const steps = ["Received", "Pending", "Under review", at < 0 ? SERVICE_STATUS[r.status].label : "Decision"];
  const now = at < 0 ? 3 : at;
  return (
    <ol className="grid grid-cols-4 gap-1.5" aria-label="Progress">
      {steps.map((s, i) => (
        <li key={s} aria-current={i === now ? "step" : undefined} className={`text-xs sm:text-sm ${i === now ? "font-extrabold text-ocean" : "text-ink/65"}`}>
          <span aria-hidden className={`mb-1.5 block h-1.5 rounded-full ${i <= now ? "bg-mint" : "bg-ice-200"}`} />{s}
        </li>
      ))}
    </ol>
  );
}

export default async function Page({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  if (!/^[0-9a-f-]{36}$/i.test(id)) notFound();
  const ctx = await requireContext();
  const p = ctx.principal, tz = ctx.tenant.timezone;
  const data = await withTenant({ tenantId: ctx.tenant.id, userId: ctx.user.id }, async (tx) => {
    const [r] = await listService(tx, p, { id });
    if (!r) return null;
    const a = serviceActions(p, r);
    return { r, a, events: await serviceEvents(tx, id, a.seesInternal), units: a.refer ? await departments(tx) : [],
      staff: a.assign ? (await holders(tx, SERVICE.work, r.department_id, [r.requested_by])).filter((h) => h.user_id !== r.assigned_to) : [] };
  });
  if (!data) notFound();
  const { r, a, events, units, staff } = data;
  const other = units.filter((u) => u.id !== r.department_id);
  const work = a.assign || a.start || a.appraise || a.decide;
  const mainIsAssign = a.assign && r.status === "received";

  const assignForm = (
    <ActionForm action={assignRequest.bind(null, id)} submitLabel="Assign" submitClassName={full(btnPrimary)} className="space-y-3">
      <Select label="Give it to" name="userId" id="as-user" required placeholder="Choose..." options={staff.map((s) => ({ value: s.user_id, label: s.user_id === p.userId ? `${s.name} (me)` : s.name }))}
        hint="They appraise it, then someone else decides." />
      <Area id="as-note" label="Instructions (optional, department only)" rows={2} />
    </ActionForm>
  );
  return (
    <div className="mx-auto max-w-5xl">
      <PageHeader title={r.subject} subtitle={r.number} actions={<Badge tone={SERVICE_STATUS[r.status].tone}>{SERVICE_STATUS[r.status].label}</Badge>} />
      <div className="grid items-start gap-5 lg:grid-cols-[minmax(0,1fr)_21rem]">
        <div className="space-y-5">
          <Card>
            <Steps r={r} />
            <p className="mt-5 whitespace-pre-wrap text-[15px]">{r.details}</p>
            <dl className="mt-4 grid grid-cols-[7.5rem_1fr] gap-y-1.5 border-t border-ice-200 pt-4 text-sm">
              <dt className="text-ink/65">Asked by</dt><dd>{r.requester}{r.requester_unit && `, ${r.requester_unit}`}</dd>
              <dt className="text-ink/65">Sent</dt><dd>{fmtDateTime(r.requested_at, tz)}</dd>
              <dt className="text-ink/65">Department</dt><dd>{r.department}</dd>
              <dt className="text-ink/65">Handled by</dt><dd>{r.assignee ?? "Not assigned yet"}</dd>
              {r.needed_by && <><dt className="text-ink/65">Needed by</dt><dd>{fmtDate(r.needed_by)}</dd></>}
              {r.urgent && <><dt className="text-ink/65">Urgency</dt><dd className="font-bold text-amber-900">Urgent</dd></>}
              {r.decided_at && <><dt className="text-ink/65">Decided by</dt><dd>{r.decider}, {fmtDateTime(r.decided_at, tz)}</dd></>}
              {r.decision_note && <><dt className="text-ink/65">Reply</dt><dd className="whitespace-pre-wrap font-semibold">{r.decision_note}</dd></>}
            </dl>
          </Card>
          {a.seesInternal && r.appraised_by && (
            <Card title="Appraisal">
              <p className="font-extrabold text-ocean">Recommends: {RECOMMENDATIONS[r.recommendation!]}</p>
              <p className="mt-2 whitespace-pre-wrap text-sm">{r.findings}</p>
              {r.estimated_cost_minor && <p className="mt-2 text-sm">Estimated cost: <strong className="tabular-nums">{kes(r.estimated_cost_minor)}</strong></p>}
              <p className="mt-2 text-xs text-ink/65">{r.appraiser}, {fmtDateTime(r.appraised_at, tz)}. The requester does not see this.</p>
            </Card>
          )}
        </div>
        <div className="order-3 lg:order-none lg:col-start-1">
          <Card title="History">
            <ol className="space-y-4">
              {events.map((e) => (
                <li key={e.id} className="border-l-2 border-mint pl-3">
                  <p className="text-sm font-bold text-ocean">{describe(e)}{e.internal && <span className="ml-2 text-xs font-semibold text-ink/65">Department only</span>}</p>
                  {e.note && <p className="mt-0.5 whitespace-pre-wrap text-sm">{e.note}</p>}
                  <p className="text-xs text-ink/65">{e.by}, {fmtDateTime(e.at, tz)}</p>
                </li>
              ))}
            </ol>
            {a.note && (
              <ActionForm action={addNote.bind(null, id)} submitLabel="Add note" submitClassName={btnGhost} className="mt-5 space-y-3 border-t border-ice-200 pt-4">
                <Area id="nt-note" label="Add a note" required />
                {a.internal && <label className="flex min-h-11 items-center gap-3 text-sm"><input type="checkbox" name="visible" className="h-5 w-5" /> Let the requester see this note</label>}
              </ActionForm>
            )}
          </Card>
        </div>
        {(work || a.withdraw) && (
          <aside className={`space-y-5 lg:order-none lg:col-start-2 lg:row-span-2 lg:row-start-1 ${work ? "order-2" : "order-4"}`}>
            {mainIsAssign && <Card title="Assign this request">{assignForm}</Card>}
            {a.start && (
              <Card title="Assigned to you">
                <ActionForm action={startReview.bind(null, id)} submitLabel="Start review" submitClassName={full(btnPrimary)}><p className="text-sm text-ink/75">The requester will see that it is under review.</p></ActionForm>
              </Card>
            )}
            {a.appraise && (
              <Card title="Your appraisal">
                <ActionForm action={appraiseRequest.bind(null, id)} submitLabel="Send for decision" submitClassName={full(btnPrimary)} className="space-y-3">
                  <Area id="ap-find" name="findings" label="What you found" required rows={5} />
                  <Select label="You recommend" name="recommendation" id="ap-rec" required placeholder="Choose..." options={opts(RECOMMENDATIONS)} />
                  <Field label="Estimated cost, KES (optional)" name="cost" id="ap-cost" inputMode="decimal" />
                </ActionForm>
              </Card>
            )}
            {a.decide && (
              <Card title="Your decision">
                <ActionForm action={approveRequest.bind(null, id)} submitLabel="Approve" submitClassName={full(btnPrimary)} className="space-y-3">
                  <Area id="dc-note" label="Reply to the requester (optional)" rows={2} />
                </ActionForm>
                <details className="mt-3"><summary className="flex min-h-11 cursor-pointer items-center text-sm font-bold text-ocean">Ask for more work</summary>
                  <ActionForm action={returnRequest.bind(null, id)} submitLabel={`Send back to ${r.assignee}`} submitClassName={full(btnGhost)} className="space-y-3"><Area id="rt-note" label="What is missing" required rows={2} /></ActionForm>
                </details>
              </Card>
            )}
            {a.assign && !mainIsAssign && <Card><details><summary className="flex min-h-11 cursor-pointer items-center text-sm font-bold text-ocean">Give it to someone else</summary>{assignForm}</details></Card>}
            {(a.refer || a.rejectEarly || a.decide) && (
              <Card>
                {a.refer && other.length > 0 && <details><summary className="flex min-h-11 cursor-pointer items-center text-sm font-bold text-ocean">Pass to another department</summary>
                  <ActionForm action={referRequest.bind(null, id)} submitLabel="Pass on" submitClassName={full(btnGhost)} className="space-y-3">
                    <Select label="Department" name="departmentId" id="rf-dept" required placeholder="Choose..." options={other.map((u) => ({ value: u.id, label: u.name }))} />
                    <Area id="rf-note" label="Reason (the requester sees it)" required rows={2} />
                  </ActionForm></details>}
                {(a.rejectEarly || a.decide) && <details><summary className="flex min-h-11 cursor-pointer items-center text-sm font-bold text-red-800">Reject</summary>
                  <ActionForm action={rejectRequest.bind(null, id)} submitLabel="Reject request" submitClassName={full(btnDanger)} className="space-y-3"><Area id="rj-note" label="Reason (the requester sees it)" required rows={2} /></ActionForm></details>}
              </Card>
            )}
            {a.withdraw && (
              <Card><details><summary className="flex min-h-11 cursor-pointer items-center text-sm font-bold text-ocean">Withdraw this request</summary>
                <ActionForm action={withdrawRequest.bind(null, id)} submitLabel="Withdraw" submitClassName={full(btnGhost)} className="space-y-3"><Area id="wd-note" label="Reason (optional)" rows={2} /></ActionForm></details></Card>
            )}
          </aside>
        )}
      </div>
    </div>
  );
}
