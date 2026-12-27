import { requireContext } from "@/lib/auth/session";
import { withTenant } from "@/lib/db";
import { can } from "@/lib/rbac/authz";
import { todayIn } from "@/lib/fleet/queries";
import { SERVICE, departments } from "@/lib/requests/service";
import { ActionForm } from "@/components/ActionForm";
import { Card, Field, NoAccess, PageHeader, btnPrimary, inputCls, labelCls } from "@/components/ui";
import { Select } from "../../../fleet/_sections/fields";
import { askDepartment } from "../../actions";

export const metadata = { title: "Ask a department" };

export default async function Page() {
  const ctx = await requireContext();
  if (!can(ctx.principal, SERVICE.create)) return <NoAccess />;
  const units = await withTenant({ tenantId: ctx.tenant.id, userId: ctx.user.id }, departments);
  return (
    <div className="mx-auto max-w-2xl">
      <PageHeader title="Ask a department" />
      <Card>
        <ActionForm action={askDepartment} submitLabel="Send request" submitClassName={`${btnPrimary} w-full`} className="space-y-4">
          <Select label="Department" name="departmentId" required placeholder="Choose..." options={units.map((u) => ({ value: u.id, label: u.name }))}
            hint="Not sure? Choose the closest one; they can pass it on." />
          <Field label="What do you need?" name="subject" required minLength={3} maxLength={120} placeholder="e.g. Repair of the presbytery roof" />
          <div>
            <label className={labelCls} htmlFor="details">Details</label>
            <textarea id="details" name="details" required minLength={5} maxLength={3000} rows={6} className={inputCls} />
          </div>
          <Field label="Needed by (optional)" name="neededBy" type="date" min={todayIn(ctx.tenant.timezone)} />
          <label className="flex min-h-11 items-center gap-3 text-sm"><input type="checkbox" name="urgent" className="h-5 w-5" /> This is urgent</label>
        </ActionForm>
      </Card>
    </div>
  );
}
