/**
 * Registration end to end: a new diocese starts with only its root unit and first administrator,
 * logins are activated by one-time invitations, and appointments and council terms keep their history.
 * Runs as the restricted app role (row-level security applies), except the platform set-up command.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import postgres from "postgres";
import { closeSql, getSql, withTenant, type Tx } from "@/lib/db";
import { hashToken } from "@/lib/auth/crypto";
import { issueInvitation } from "@/lib/auth/invitations";
import { createDiocese, type CreatedDiocese } from "../scripts/lib/create-diocese";
import type { SeedResult } from "../scripts/lib/seeder";
import { freshDatabase } from "./fixtures";

let data: SeedResult;
let T: string;
let U: Record<string, string>;
let units: Record<string, string>;
let made: CreatedDiocese;

beforeAll(async () => {
  data = await freshDatabase();
  T = data.tenants.mwangaza.id;
  U = data.tenants.mwangaza.users;
  units = data.tenants.mwangaza.units;
  made = await createDiocese(process.env.TEST_DATABASE_ADMIN_URL!, {
    name: "Diocese of Test Valley", shortCode: "test-valley",
    admin: { fullName: "Ruth Kamau", title: "Sr.", category: "religious", email: "ruth.admin@testvalley.example" },
    appUrl: "https://church-os.example/",
  });
}, 120_000);
afterAll(async () => { await closeSql(); });

const inT = <R,>(fn: (tx: Tx) => Promise<R>) => withTenant({ tenantId: T, userId: U.admin }, fn);
const inNew = <R,>(fn: (tx: Tx) => Promise<R>) => withTenant({ tenantId: made.tenantId, userId: made.adminUserId }, fn);
const tokenOf = (url: string) => url.split("/invite/")[1];
const find = (token: string) => getSql()<{ user_id: string; email: string; diocese: string; invitation_id: string }[]>`SELECT * FROM auth_find_invitation(${hashToken(token)})`;

describe("new diocese set-up", () => {
  it("creates only the root unit and a registered first administrator holding the super administrator role", async () => {
    const r = await inNew(async (tx) => ({
      units: await tx<{ kind: string; name: string }[]>`SELECT kind, name FROM org_units`,
      regs: await tx<{ kind: string }[]>`SELECT kind FROM registrations ORDER BY kind`,
      user: await tx<{ status: string; person: string }[]>`SELECT u.status, p.full_name AS person FROM users u JOIN persons p ON p.id = u.person_id`,
      roles: await tx<{ code: string; scope_type: string }[]>`SELECT r.code, ra.scope_type FROM role_assignments ra JOIN roles r ON r.id = ra.role_id`,
      audit: await tx<{ action: string }[]>`SELECT action FROM audit_events`,
    }));
    expect(r.units).toEqual([{ kind: "diocese", name: "Diocese of Test Valley" }]);
    expect(r.regs.map((x) => x.kind)).toEqual(["org_unit", "person", "user"]);
    expect(r.user).toEqual([{ status: "invited", person: "Ruth Kamau" }]);
    expect(r.roles).toEqual([{ code: "super_administrator", scope_type: "tenant" }]);
    expect(r.audit.map((a) => a.action)).toContain("platform.diocese.create");
    expect(made.inviteUrl).toMatch(/^https:\/\/church-os\.example\/invite\/[A-Za-z0-9_-]{40,}$/);
  });
  it("cannot reuse a short code or an email that already has a login", async () => {
    const again = (code: string, email: string) => createDiocese(process.env.TEST_DATABASE_ADMIN_URL!,
      { name: "Diocese X", shortCode: code, admin: { fullName: "Some One", email }, appUrl: "http://x" });
    await expect(again("test-valley", "new@x.example")).rejects.toThrow(/already exists/);
    await expect(again("another-one", "ruth.admin@testvalley.example")).rejects.toThrow(/already has a login/);
  });
  it("cannot see the new diocese from another diocese", async () => {
    const seen = await inT((tx) => tx`SELECT 1 FROM users WHERE email = 'ruth.admin@testvalley.example'`);
    expect(seen).toHaveLength(0);
  });
});

describe("invitations", () => {
  it("the link finds the login before sign-in, sets the password once, and is then spent", async () => {
    const token = tokenOf(made.inviteUrl);
    const [inv] = await find(token);
    expect(inv).toMatchObject({ email: "ruth.admin@testvalley.example", diocese: "Diocese of Test Valley" });
    await inNew(async (tx) => {
      await tx`UPDATE users SET password_hash = 'scrypt$test', status = 'active' WHERE id = ${inv.user_id} AND status = 'invited'`;
      await tx`UPDATE user_invitations SET used_at = now() WHERE id = ${inv.invitation_id}`;
    });
    expect(await find(token)).toHaveLength(0);
    await expect(inNew((tx) => tx`UPDATE user_invitations SET used_at = now() WHERE id = ${inv.invitation_id}`)).rejects.toThrow(/already been used or withdrawn/);
  });
  it("an invited login has no usable password, and a new link withdraws the old one", async () => {
    const userId = await inT(async (tx) => {
      const [p] = await tx<{ id: string }[]>`INSERT INTO persons (tenant_id, full_name, category, home_org_unit_id, created_by)
        VALUES (app_tenant_id(), 'Invited Person', 'lay', ${units.stJoseph}, ${U.admin}) RETURNING id`;
      const [u] = await tx<{ id: string }[]>`INSERT INTO users (tenant_id, person_id, email, display_name, password_hash, status, created_by)
        VALUES (app_tenant_id(), ${p.id}, 'invited.person@example.org', 'Invited Person', '!invited', 'invited', ${U.admin}) RETURNING id`;
      return u.id;
    });
    const first = await inT((tx) => issueInvitation(tx, userId, U.admin));
    const second = await inT((tx) => issueInvitation(tx, userId, U.admin));
    expect(await find(first.token)).toHaveLength(0);
    expect(await find(second.token)).toHaveLength(1);
    const open = await inT((tx) => tx`SELECT 1 FROM user_invitations WHERE user_id = ${userId} AND used_at IS NULL AND revoked_at IS NULL`);
    expect(open).toHaveLength(1);
    await expect(inT((tx) => tx`UPDATE user_invitations SET token_hash = 'x' WHERE user_id = ${userId} AND revoked_at IS NULL`)).rejects.toThrow(/cannot be changed/);
    const [u] = await getSql()<{ password_hash: string }[]>`SELECT password_hash FROM auth_find_user_by_email('invited.person@example.org')`;
    expect(u.password_hash.startsWith("scrypt$")).toBe(false);
  });
  it("an expired link cannot be used", async () => {
    const admin = postgres(process.env.TEST_DATABASE_ADMIN_URL!, { max: 1, onnotice: () => {} });
    try {
      const [i] = await admin<{ id: string; user_id: string }[]>`
        SELECT i.id, i.user_id FROM user_invitations i JOIN users u ON u.id = i.user_id
         WHERE u.email = 'invited.person@example.org' AND i.revoked_at IS NULL`;
      // Age it (as the owner, bypassing the guard by recreating it expired).
      await admin`UPDATE user_invitations SET revoked_at = now(), revoked_by = ${U.admin} WHERE id = ${i.id}`;
      await admin`INSERT INTO user_invitations (tenant_id, user_id, token_hash, created_by, created_at, expires_at)
                  VALUES (${T}, ${i.user_id}, ${hashToken("expired-token-for-test-0000000000")}, ${U.admin}, now() - interval '9 days', now() - interval '2 days')`;
    } finally { await admin.end(); }
    expect(await find("expired-token-for-test-0000000000")).toHaveLength(0);
    await expect(inT((tx) => tx`UPDATE user_invitations SET used_at = now() WHERE token_hash = ${hashToken("expired-token-for-test-0000000000")}`))
      .rejects.toThrow(/expired/);
  });
});

describe("appointments and councils keep their history", () => {
  it("one parish priest at a time; a term is ended with a reason, never edited", async () => {
    const [cur] = await inT((tx) => tx<{ id: string; person_id: string }[]>`
      SELECT id, person_id FROM appointments WHERE office = 'parish_priest' AND org_unit_id = ${units.stJoseph} AND valid_to IS NULL`);
    const [other] = await inT((tx) => tx<{ id: string }[]>`SELECT id FROM persons WHERE id <> ${cur.person_id} AND category = 'clergy' LIMIT 1`);
    await expect(inT((tx) => tx`INSERT INTO appointments (tenant_id, person_id, office, org_unit_id, valid_from)
      VALUES (app_tenant_id(), ${other.id}, 'parish_priest', ${units.stJoseph}, '2026-11-01')`)).rejects.toThrow(/appointments_single_holder/);
    await expect(inT((tx) => tx`UPDATE appointments SET person_id = ${other.id} WHERE id = ${cur.id}`)).rejects.toThrow(/cannot change/);
    await expect(inT((tx) => tx`UPDATE appointments SET valid_to = '2026-11-01' WHERE id = ${cur.id}`)).rejects.toThrow(/Give a reason/);
    // Succession: end the current term, then the new one starts that day.
    await inT(async (tx) => {
      await tx`UPDATE appointments SET valid_to = '2026-11-01', end_reason = 'Transferred to another parish', ended_by = ${U.admin} WHERE id = ${cur.id}`;
      await tx`INSERT INTO appointments (tenant_id, person_id, office, org_unit_id, valid_from, created_by)
               VALUES (app_tenant_id(), ${other.id}, 'parish_priest', ${units.stJoseph}, '2026-11-01', ${U.admin})`;
    });
    await expect(inT((tx) => tx`UPDATE appointments SET valid_to = '2026-12-01', end_reason = 'Second ending' WHERE id = ${cur.id}`)).rejects.toThrow(/already ended/);
    const assistants = await inT((tx) => tx`SELECT 1 FROM appointments WHERE office = 'assistant_priest'`);
    expect(assistants.length).toBeGreaterThan(0); // several-holder offices are untouched by the rule
  });
  it("a person sits on a council once at a time", async () => {
    const [m] = await inT((tx) => tx<{ council_id: string; person_id: string }[]>`SELECT council_id, person_id FROM council_members WHERE valid_to IS NULL LIMIT 1`);
    await expect(inT((tx) => tx`INSERT INTO council_members (tenant_id, council_id, person_id, valid_from)
      VALUES (app_tenant_id(), ${m.council_id}, ${m.person_id}, '2026-10-01')`)).rejects.toThrow(/council_members_no_overlap/);
  });
});
