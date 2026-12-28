import { ActionForm } from "@/components/ActionForm";
import { Card, btnMint, inputCls } from "@/components/ui";
import type { AppContext } from "@/lib/auth/session";
import type { Tx } from "@/lib/db";
import { can } from "@/lib/rbac/authz";
import { PARTY_USES, partyOptions, typedNames, type PartyUse } from "@/lib/registration-registers";
import { linkTypedName } from "../register-actions";

/** Older records that name an organisation as typed text: choose which registered one each name means. */
export async function loadTypedNames(tx: Tx, ctx: AppContext) {
  const uses = (Object.keys(PARTY_USES) as PartyUse[]).filter((u) => can(ctx.principal, PARTY_USES[u].view));
  const names = await typedNames(tx, uses);
  const options = new Map<PartyUse, { id: string; name: string }[]>();
  for (const use of new Set(names.map((x) => x.use))) options.set(use, await partyOptions(tx, use));
  return { names, options, canLink: can(ctx.principal, "registration.partner.create") };
}

export function TypedNames({ names, options, canLink }: Awaited<ReturnType<typeof loadTypedNames>>) {
  if (!names.length) return null;
  return (
    <Card title="Names to link to a registered organisation" className="mb-5">
      <p className="mb-3 text-sm text-ink/70">Register the organisation first if it is not in the list. The name typed at the time stays on the old records.</p>
      <ul className="divide-y divide-ice-200">
        {names.map(({ use, name, n }) => (
          <li key={`${use}:${name}`} className="grid items-center gap-2 py-3 md:grid-cols-2">
            <div><span className="font-bold text-ocean">{name}</span>
              <div className="text-xs text-ink/70">{PARTY_USES[use].label}, {n} {n === 1 ? "record" : "records"}</div></div>
            {canLink && <ActionForm action={linkTypedName.bind(null, use, name)} submitLabel="Link" submitClassName={btnMint} className="flex flex-wrap items-center gap-2">
              <select name="party" required defaultValue={options.get(use)?.find((o) => o.name.toLowerCase() === name.toLowerCase())?.id ?? ""}
                aria-label={`Registered organisation for ${name}`} className={`${inputCls} min-w-0 flex-1`}>
                <option value="" disabled>Choose...</option>
                {PARTY_USES[use].kinds === null && <option value="self">The person each bill is for</option>}
                {options.get(use)?.map((o) => <option key={o.id} value={o.id}>{o.name}</option>)}
              </select>
            </ActionForm>}
          </li>
        ))}
      </ul>
    </Card>
  );
}
