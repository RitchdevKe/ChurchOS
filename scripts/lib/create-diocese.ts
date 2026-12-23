import postgres from "postgres";
import { hashToken, newToken } from "../../src/lib/auth/crypto";
import { upsertCatalogue, seedRoles } from "./seeder";

type Sql = postgres.Sql;

export type NewDiocese = {
  name: string;
  shortCode: string;
  jurisdiction?: "diocese" | "archdiocese" | "military_ordinariate" | "other";
  timezone?: string;
  baseCurrency?: string;
  admin: { fullName: string; title?: string | null; category?: "clergy" | "religious" | "lay" | "other"; email: string };
  /** Public address of the app, for the invitation link. */
  appUrl: string;
};

export type CreatedDiocese = { tenantId: string; rootUnitId: string; adminUserId: string; inviteUrl: string; expiresAt: Date };

const INVITE_DAYS = 7;

/**
 * Set up a new diocese with nothing in it but its root unit and its first administrator.
 * Run once per diocese by the platform operator. The administrator is a registered person with a
 * login holding the Diocesan Super Administrator role, and receives a one-time link to set their own
 * password; nobody else ever knows it. Everything else (deaneries, parishes, books, people, logins)
 * is then registered in the app, so every record is traceable to the person who registered it.
 */
export async function createDiocese(adminUrl: string, d: NewDiocese): Promise<CreatedDiocese> {
  const shortCode = d.shortCode.trim().toLowerCase();
  const email = d.admin.email.trim().toLowerCase();
  if (!/^[a-z0-9-]{2,32}$/.test(shortCode)) throw new Error("Short code: 2-32 lowercase letters, digits or dashes");
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) throw new Error("Enter a valid administrator email");
  if (d.name.trim().length < 3 || d.admin.fullName.trim().length < 3) throw new Error("Give the diocese's name and the administrator's full name");

  const sql = postgres(adminUrl, { max: 1, onnotice: () => {} });
  try {
    const [clash] = await sql`SELECT 1 FROM tenants WHERE short_code = ${shortCode}`;
    if (clash) throw new Error(`A diocese with short code '${shortCode}' already exists`);
    const [taken] = await sql`SELECT 1 FROM users WHERE email = ${email}`;
    if (taken) throw new Error(`${email} already has a login`);
    await upsertCatalogue(sql);

    return await sql.begin(async (tx) => {
      const t = tx as unknown as Sql;
      const [tenant] = await t<{ id: string }[]>`
        INSERT INTO tenants (name, short_code, jurisdiction) VALUES (${d.name.trim()}, ${shortCode}, ${d.jurisdiction ?? "diocese"}) RETURNING id`;
      const T = tenant.id;
      await t`SELECT set_config('app.tenant_id', ${T}, true)`;
      await t`INSERT INTO tenant_settings (tenant_id, timezone, base_currency, labels) VALUES (${T}, ${d.timezone ?? "Africa/Nairobi"}, ${d.baseCurrency ?? "KES"}, ${t.json({
        deanery: "Deanery", deanery_plural: "Deaneries", parish: "Parish", parish_plural: "Parishes",
        outstation: "Outstation", outstation_plural: "Outstations",
      })})`;
      await t`INSERT INTO tenant_profiles (tenant_id, display_name) VALUES (${T}, ${d.name.trim()})`;
      const [root] = await t<{ id: string }[]>`
        INSERT INTO org_units (tenant_id, kind, name, code) VALUES (${T}, 'diocese', ${d.name.trim()}, 'DIO') RETURNING id`;
      const roles = await seedRoles(t, T);
      const [person] = await t<{ id: string }[]>`
        INSERT INTO persons (tenant_id, full_name, title, category, email, home_org_unit_id)
        VALUES (${T}, ${d.admin.fullName.trim()}, ${d.admin.title?.trim() || null}, ${d.admin.category ?? "lay"}, ${email}, ${root.id}) RETURNING id`;
      const displayName = [d.admin.title?.trim(), d.admin.fullName.trim()].filter(Boolean).join(" ");
      const [user] = await t<{ id: string }[]>`
        INSERT INTO users (tenant_id, person_id, email, display_name, password_hash, status)
        VALUES (${T}, ${person.id}, ${email}, ${displayName}, '!invited', 'invited') RETURNING id`;
      await t`INSERT INTO role_assignments (tenant_id, user_id, role_id, scope_type, include_descendants, reason)
              VALUES (${T}, ${user.id}, ${roles.super_administrator}, 'tenant', true, 'First administrator, at diocese set-up')`;
      const token = newToken();
      const expiresAt = new Date(Date.now() + INVITE_DAYS * 86400_000);
      await t`INSERT INTO user_invitations (tenant_id, user_id, token_hash, created_by, expires_at)
              VALUES (${T}, ${user.id}, ${hashToken(token)}, NULL, ${expiresAt})`;
      await t`INSERT INTO audit_events (tenant_id, action, entity_type, entity_id, details)
              VALUES (${T}, 'platform.diocese.create', 'tenant', ${T}, ${t.json({ name: d.name.trim(), short_code: shortCode, first_administrator: email })})`;
      return { tenantId: T, rootUnitId: root.id, adminUserId: user.id, inviteUrl: `${d.appUrl.replace(/\/+$/, "")}/invite/${token}`, expiresAt };
    });
  } finally {
    await sql.end();
  }
}
