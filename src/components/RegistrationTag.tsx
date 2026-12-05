import Link from "next/link";
import { requireContext } from "@/lib/auth/session";
import { withTenant } from "@/lib/db";
import { KINDS, type Kind } from "@/lib/registry/catalog";
import { registrationOf } from "@/lib/registry/queries";

/**
 * "Registered as REG-VEH-00003 · owned by … · steward …", linking to the record's trail.
 * Pass several refs to show what an operational record (a trip, a batch) traces back to.
 */
export async function RegistrationTag({ refs, className }: { refs: { kind: Kind; id: string | null | undefined }[]; className?: string }) {
  const ctx = await requireContext();
  const regs = await withTenant({ tenantId: ctx.tenant.id, userId: ctx.user.id }, async (tx) =>
    Promise.all(refs.filter((r) => r.id).map((r) => registrationOf(tx, ctx.principal, r.kind, r.id!))));
  const shown = regs.filter((r) => r !== null);
  if (!shown.length) return null;
  const single = refs.length === 1;
  return (
    <div className={`rounded-xl border border-ocean/15 bg-ice/50 px-3 py-2 text-xs text-ink/80 ${className ?? ""}`}>
      <span className="mr-1 font-extrabold uppercase tracking-wider text-ocean/70">{single ? "Registration" : "Traces to"}</span>
      {shown.map((r, i) => (
        <span key={r.id} className="mr-3 inline-block">
          {!single && <span className="text-ink/60">{KINDS[r.kind].label}: </span>}
          <Link href={`/registration/registry/${r.id}`} className="font-mono font-bold text-ocean underline">{r.number}</Link>
          {single && <> · owned by <strong>{r.owner}</strong> · steward {r.steward ?? "none"}</>}
          {i < shown.length - 1 && !single && ""}
        </span>
      ))}
    </div>
  );
}
