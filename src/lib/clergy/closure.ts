import type { Tx } from "@/lib/db";
import { UserError } from "@/lib/actions-util";
import { addServiceEvent } from "@/lib/requests/service";
import { nextMonth, monthStart, type Closure } from "./clergy";

const n = (count: number, one: string, many = `${one}s`) => `${count} ${count === 1 ? one : many}`;

/**
 * Close a person's affairs after a confirmed death, inside the caller's transaction. Assumed steps
 * (the Diocese has not yet confirmed them): the login closes; roles, appointments and council seats end;
 * vehicles return to the diocesan pool; studies, medical cover and allowances stop; and service requests
 * they were handling go back to the department. Anything needing judgement is listed for a person to do.
 * Every step only ends an open record: the history stays.
 */
export async function closeAffairs(tx: Tx, o: { personId: string; diedOn: string; by: string; today: string }): Promise<{ closure: Closure; released: { id: string; number: string; department_id: string }[] }> {
  const { personId, diedOn, by, today } = o;
  const done: string[] = [], todo: Closure["todo"] = [];
  const logins = (await tx<{ id: string }[]>`SELECT id FROM users WHERE person_id = ${personId} FOR UPDATE`).map((u) => u.id);
  if (logins.includes(by)) throw new UserError("This record is linked to your own login.");

  if (logins.length) {
    const [last] = await tx<{ last: boolean }[]>`
      SELECT EXISTS (SELECT 1 FROM role_assignments ra JOIN roles r ON r.id = ra.role_id
                      WHERE ra.user_id = ANY(${logins}::uuid[]) AND r.code = 'super_administrator' AND (ra.valid_to IS NULL OR ra.valid_to > now()))
         AND NOT EXISTS (SELECT 1 FROM role_assignments ra JOIN roles r ON r.id = ra.role_id JOIN users u ON u.id = ra.user_id
                      WHERE ra.user_id <> ALL(${logins}::uuid[]) AND u.status = 'active' AND r.code = 'super_administrator'
                        AND ra.valid_from <= now() AND (ra.valid_to IS NULL OR ra.valid_to > now())) AS last`;
    if (last.last) throw new UserError("They are the only active Super Administrator; give that role to someone else first.");
    await tx`UPDATE users SET status = 'disabled' WHERE id = ANY(${logins}::uuid[])`;
    await tx`UPDATE sessions SET revoked_at = now() WHERE user_id = ANY(${logins}::uuid[]) AND revoked_at IS NULL`;
    await tx`UPDATE user_invitations SET revoked_at = now(), revoked_by = ${by} WHERE user_id = ANY(${logins}::uuid[]) AND used_at IS NULL AND revoked_at IS NULL`;
    await tx`UPDATE delegations SET revoked_at = now() WHERE (delegator_user_id = ANY(${logins}::uuid[]) OR delegate_user_id = ANY(${logins}::uuid[])) AND revoked_at IS NULL AND valid_to > now()`;
    const roles = await tx`UPDATE role_assignments SET valid_to = greatest(now(), valid_from) WHERE user_id = ANY(${logins}::uuid[]) AND (valid_to IS NULL OR valid_to > now())`;
    done.push(`Login closed and ${n(roles.count, "role")} ended`);
  }

  const terms = await tx<{ office: string; unit: string }[]>`
    WITH ended AS (UPDATE appointments SET valid_to = greatest(${diedOn}::date, valid_from + 1), end_reason = 'Died in office', ended_by = ${by}
                    WHERE person_id = ${personId} AND valid_to IS NULL RETURNING office, org_unit_id)
    SELECT e.office, o.name AS unit FROM ended e JOIN org_units o ON o.id = e.org_unit_id`;
  for (const t of terms) {
    const office = t.office.replace(/_/g, " ");
    done.push(`Appointment as ${office}, ${t.unit}, ended`);
    todo.push({ text: `Appoint a new ${office} for ${t.unit}`, href: "/registration/organisation?tab=governance" });
  }
  const seats = await tx`UPDATE council_members SET valid_to = greatest(${diedOn}::date, valid_from + 1), end_reason = 'Died in office', ended_by = ${by} WHERE person_id = ${personId} AND valid_to IS NULL`;
  if (seats.count) { done.push(`${n(seats.count, "council seat")} ended`); todo.push({ text: "Fill the empty council seat", href: "/registration/organisation?tab=governance" }); }

  const cars = await tx<{ id: string; vehicle_id: string; reg: string; next: string }[]>`
    SELECT c.id, c.vehicle_id, v.registration_no AS reg, greatest(${today}::date, c.valid_from + 1)::text AS next
      FROM vehicle_custodians c JOIN vehicles v ON v.id = c.vehicle_id WHERE c.person_id = ${personId} AND c.valid_to IS NULL FOR UPDATE OF c`;
  for (const c of cars) {
    await tx`UPDATE vehicle_custodians SET valid_to = ${c.next}::date WHERE id = ${c.id}`;
    await tx`INSERT INTO vehicle_custodians (tenant_id, vehicle_id, org_unit_id, holder_kind, unallocated_reason, valid_from, reason, created_by)
             VALUES (app_tenant_id(), ${c.vehicle_id}, tenant_root_unit(app_tenant_id()), 'unallocated', 'custodian_deceased', ${c.next}::date, 'Custodian died; returned to the diocesan pool', ${by})`;
    done.push(`Vehicle ${c.reg} returned to the diocesan pool`);
    todo.push({ text: `Collect ${c.reg}, its keys and logbook, then give it to someone`, href: `/fleet/vehicles/${c.vehicle_id}` });
  }
  const driver = await tx`UPDATE drivers SET status = 'left', status_note = 'Deceased', updated_by = ${by}, updated_at = now() WHERE person_id = ${personId} AND status <> 'left'`;
  if (driver.count) done.push("Removed from the list of drivers");

  const studies = await tx`UPDATE study_programmes SET status = 'withdrawn', ended_on = greatest(${diedOn}::date, start_on), status_note = 'Deceased', updated_by = ${by}, updated_at = now()
                            WHERE person_id = ${personId} AND status NOT IN ('completed','withdrawn')`;
  if (studies.count) { done.push("Studies closed"); todo.push({ text: "Tell the university and any sponsor", href: "/welfare" }); }
  const cover = await tx`UPDATE medical_cover SET valid_to = greatest(${diedOn}::date, valid_from) + 1, end_reason = 'Deceased' WHERE person_id = ${personId} AND valid_to IS NULL`;
  if (cover.count) { done.push("Medical cover ended"); todo.push({ text: "Tell the medical insurer", href: "/welfare/health-insurance" }); }

  // Allowances are monthly: the month of death is the last one listed for HR.
  const stop = monthStart(nextMonth(diedOn.slice(0, 7)));
  const paid = await tx`UPDATE clergy_allowances SET valid_to = greatest(${stop}::date, valid_from), ended_by = ${by}, end_reason = 'Deceased' WHERE person_id = ${personId} AND status = 'approved' AND valid_to IS NULL`;
  const asked = await tx`UPDATE clergy_allowances SET status = 'rejected', decided_by = ${by}, decided_at = now(), decision_note = 'Deceased' WHERE person_id = ${personId} AND status = 'requested'`;
  if (paid.count) { done.push(`${n(paid.count, "monthly allowance")} stopped after the month of death`); todo.push({ text: "HR and payroll: confirm the last payment", href: "/welfare/clergy?tab=monthly" }); }
  if (asked.count) done.push(`${n(asked.count, "allowance request")} closed`);

  const released = await tx<{ id: string; number: string; department_id: string }[]>`
    UPDATE service_requests SET status = 'received', assigned_to = NULL, assigned_at = NULL, recommendation = NULL, findings = NULL, estimated_cost_minor = NULL,
           appraised_by = NULL, appraised_at = NULL
     WHERE assigned_to = ANY(${logins}::uuid[]) AND status IN ('pending','under_review') RETURNING id, number, department_id`;
  for (const r of released) await addServiceEvent(tx, r.id, by, "released");
  if (released.length) done.push(`${n(released.length, "service request")} they were handling sent back to be reassigned`);
  const own = await tx<{ id: string; number: string }[]>`SELECT id, number FROM service_requests WHERE requested_by = ANY(${logins}::uuid[]) AND status IN ('received','pending','under_review') ORDER BY number`;
  for (const r of own) todo.push({ text: `Decide whether to continue their request ${r.number}`, href: `/requests/service/${r.id}` });
  const trips = await tx<{ id: string; number: string }[]>`SELECT id, number FROM trips WHERE requested_by = ANY(${logins}::uuid[]) AND status IN ('requested','hod_approved','approved','in_progress') ORDER BY number`;
  for (const t of trips) todo.push({ text: `Cancel or keep the vehicle booking ${t.number}`, href: `/fleet/trips/${t.id}` });
  const bills = await tx<{ id: string; number: string }[]>`SELECT id, number FROM welfare_expenses WHERE person_id = ${personId} AND status IN ('requested','approved') ORDER BY number`;
  for (const b of bills) todo.push({ text: `Settle or close welfare expense ${b.number}`, href: `/welfare/expenses/${b.id}` });

  await tx`UPDATE clergy_statuses SET valid_to = greatest(${diedOn}::date, valid_from + 1), ended_by = ${by} WHERE person_id = ${personId} AND valid_to IS NULL`;
  await tx`INSERT INTO clergy_statuses (tenant_id, person_id, status, valid_from, created_by)
           SELECT app_tenant_id(), ${personId}, 'deceased', greatest(${diedOn}::date, max(valid_to)), ${by} FROM clergy_statuses WHERE person_id = ${personId}`;
  await tx`UPDATE persons SET status = 'deceased' WHERE id = ${personId}`;
  done.push("Marked as deceased");
  return { closure: { done, todo }, released };
}
