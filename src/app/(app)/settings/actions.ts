"use server";

import { z } from "zod";
import { settingsAction } from "@/lib/settings/run";
import { UserError } from "@/lib/actions-util";
import { audit } from "@/lib/audit/log";
import type { ActionResult } from "@/components/ActionForm";

const opt = (max: number) => z.string().trim().max(max).transform((v) => (v === "" ? null : v));

const Profile = z.object({
  displayName: z.string().trim().min(2, "A display name is required").max(120),
  legalName: opt(200), motto: opt(160), physicalAddress: opt(300), postalAddress: opt(200),
  phone: opt(40).refine((v) => v == null || /^\+?[0-9 ()-]{7,20}$/.test(v), "A phone number may only contain digits, spaces and +"),
  email: opt(160).refine((v) => v == null || z.email().safeParse(v).success, "An official email must be a valid address"),
  website: opt(200).refine((v) => v == null || /^https?:\/\/\S+$/.test(v), "A website must start with http:// or https://"),
  kraPin: opt(11).transform((v) => v?.toUpperCase() ?? null)
    .refine((v) => v == null || /^[A-Z][0-9]{9}[A-Z]$/.test(v), "A KRA PIN is one letter, 9 digits and one letter, e.g. P051234567X"),
  registrationNumber: opt(80),
});

export async function updateProfile(_: ActionResult, form: FormData): Promise<ActionResult> {
  const parsed = Profile.safeParse(Object.fromEntries(form));
  if (!parsed.success) return { error: parsed.error.issues[0]?.message ?? "Check the form." };
  const v = parsed.data;
  return settingsAction("settings.general.configure", "/settings/profile", async (ctx, tx) => {
    const [before] = await tx`SELECT display_name, legal_name, motto, physical_address, postal_address, phone, email, website,
                                     kra_pin, registration_number FROM tenant_profiles`;
    await tx`
      INSERT INTO tenant_profiles (tenant_id, display_name, legal_name, motto, physical_address, postal_address, phone, email,
                                   website, kra_pin, registration_number, updated_by)
      VALUES (app_tenant_id(), ${v.displayName}, ${v.legalName}, ${v.motto}, ${v.physicalAddress}, ${v.postalAddress}, ${v.phone},
              ${v.email}, ${v.website}, ${v.kraPin}, ${v.registrationNumber}, ${ctx.user.id})
      ON CONFLICT (tenant_id) DO UPDATE SET display_name = EXCLUDED.display_name, legal_name = EXCLUDED.legal_name,
        motto = EXCLUDED.motto, physical_address = EXCLUDED.physical_address, postal_address = EXCLUDED.postal_address,
        phone = EXCLUDED.phone, email = EXCLUDED.email, website = EXCLUDED.website, kra_pin = EXCLUDED.kra_pin,
        registration_number = EXCLUDED.registration_number, updated_at = now(), updated_by = EXCLUDED.updated_by`;
    await audit(tx, { action: "settings.profile.update", entityType: "tenant_profiles", entityId: ctx.tenant.id,
      actorUserId: ctx.user.id, details: { before: before ?? null, after: v } });
    return "Profile saved.";
  });
}

const LOGO_MAX = 512 * 1024;

/** Identify the image from its bytes, never from the file name or browser-declared type. */
function sniffImage(b: Uint8Array): "image/png" | "image/jpeg" | "image/webp" | null {
  if (b.length > 8 && b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47) return "image/png";
  if (b.length > 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return "image/jpeg";
  if (b.length > 12 && String.fromCharCode(...b.slice(0, 4)) === "RIFF" && String.fromCharCode(...b.slice(8, 12)) === "WEBP") return "image/webp";
  return null;
}

export async function uploadLogo(_: ActionResult, form: FormData): Promise<ActionResult> {
  const file = form.get("logo");
  if (!(file instanceof File) || file.size === 0) return { error: "Choose an image file first." };
  if (file.size > LOGO_MAX) return { error: "A logo must be 512 KB or smaller." };
  const bytes = new Uint8Array(await file.arrayBuffer());
  const mime = sniffImage(bytes);
  if (!mime) return { error: "A logo must be a PNG, JPEG or WebP image." };
  return settingsAction("settings.general.configure", ["/settings/profile", "/"], async (ctx, tx) => {
    await tx`UPDATE tenant_profiles SET logo_mime = ${mime}, logo_data = ${Buffer.from(bytes)}, logo_updated_at = now(),
               updated_at = now(), updated_by = ${ctx.user.id}`;
    await audit(tx, { action: "settings.branding.logo_upload", entityType: "tenant_profiles", entityId: ctx.tenant.id,
      actorUserId: ctx.user.id, details: { mime, bytes: bytes.length } });
    return "Logo updated.";
  });
}

export async function removeLogo(): Promise<ActionResult> {
  return settingsAction("settings.general.configure", ["/settings/profile", "/"], async (ctx, tx) => {
    const [r] = await tx`SELECT logo_mime FROM tenant_profiles`;
    if (!r?.logo_mime) throw new UserError("There is no custom logo to remove.");
    await tx`UPDATE tenant_profiles SET logo_mime = NULL, logo_data = NULL, logo_updated_at = now(), updated_at = now(), updated_by = ${ctx.user.id}`;
    await audit(tx, { action: "settings.branding.logo_remove", entityType: "tenant_profiles", entityId: ctx.tenant.id, actorUserId: ctx.user.id });
    return "Custom logo removed. The Church OS mark is used again.";
  });
}

const Locale = z.object({
  timezone: z.string().refine((tz) => { try { new Intl.DateTimeFormat("en", { timeZone: tz }); return true; } catch { return false; } }, "Unknown timezone"),
  baseCurrency: z.string().trim().toUpperCase().regex(/^[A-Z]{3}$/, "Currency must be a 3-letter ISO code"),
  dateFormat: z.enum(["dd/MM/yyyy", "yyyy-MM-dd", "d MMM yyyy"]),
  fyStartMonth: z.coerce.number().int().min(1).max(12),
  deaneryLabel: z.string().trim().min(2).max(40),
  parishLabel: z.string().trim().min(2).max(40),
  outstationLabel: z.string().trim().min(2).max(40),
});

const plural = (s: string) => (/(y)$/i.test(s) && !/[aeiou]y$/i.test(s) ? s.slice(0, -1) + "ies" : /(s|sh|ch|x)$/i.test(s) ? s + "es" : s + "s");

export async function updateLocale(_: ActionResult, form: FormData): Promise<ActionResult> {
  const parsed = Locale.safeParse(Object.fromEntries(form));
  if (!parsed.success) return { error: parsed.error.issues[0]?.message ?? "Check the form." };
  const v = parsed.data;
  return settingsAction("settings.general.configure", "/", async (ctx, tx) => {
    const [before] = await tx`SELECT timezone, base_currency, date_format, fy_start_month, labels FROM tenant_settings`;
    const labels = {
      ...(before.labels ?? {}),
      deanery: v.deaneryLabel, deanery_plural: plural(v.deaneryLabel),
      parish: v.parishLabel, parish_plural: plural(v.parishLabel),
      outstation: v.outstationLabel, outstation_plural: plural(v.outstationLabel),
    };
    await tx`UPDATE tenant_settings SET timezone = ${v.timezone}, base_currency = ${v.baseCurrency}, date_format = ${v.dateFormat},
               fy_start_month = ${v.fyStartMonth}, labels = ${tx.json(labels)}, updated_at = now(), updated_by = ${ctx.user.id}`;
    await audit(tx, { action: "settings.general.configure", entityType: "tenant_settings", entityId: ctx.tenant.id,
      actorUserId: ctx.user.id, details: { before, after: { ...v, labels } } });
    return "Locale and terminology saved.";
  });
}

const Security = z.object({
  mfaRequired: z.enum(["on", "off"]),
  sessionHours: z.coerce.number().int().min(1, "A session must last at least 1 hour").max(24, "A session can last at most 24 hours"),
});

export async function updateSecurity(_: ActionResult, form: FormData): Promise<ActionResult> {
  const parsed = Security.safeParse({ mfaRequired: form.get("mfaRequired") ?? "off", sessionHours: form.get("sessionHours") });
  if (!parsed.success) return { error: parsed.error.issues[0]?.message ?? "Check the form." };
  const v = parsed.data;
  return settingsAction("settings.access.administer", "/settings/roles", async (ctx, tx) => {
    const [before] = await tx`SELECT mfa_required_for_privileged, session_hours FROM tenant_settings`;
    await tx`UPDATE tenant_settings SET mfa_required_for_privileged = ${v.mfaRequired === "on"}, session_hours = ${v.sessionHours},
               updated_at = now(), updated_by = ${ctx.user.id}`;
    await audit(tx, { action: "settings.security.configure", entityType: "tenant_settings", entityId: ctx.tenant.id,
      actorUserId: ctx.user.id, details: { before, after: { mfa_required_for_privileged: v.mfaRequired === "on", session_hours: v.sessionHours } } });
    return v.mfaRequired === "on" ? "Security settings saved." : "Saved. Two-step verification is now OFF for privileged roles.";
  });
}
