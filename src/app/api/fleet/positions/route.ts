import { createHash, timingSafeEqual } from "node:crypto";
import { z } from "zod";
import { withTenant } from "@/lib/db";
import { audit } from "@/lib/audit/log";
import { TRACKING_CREDENTIAL_REF } from "@/lib/integrations";

export const dynamic = "force-dynamic";

/**
 * Inbound GPS positions from the diocese's tracking provider.
 *
 *   POST /api/fleet/positions
 *   X-ChurchOS-Tenant: <tenant id>
 *   Authorization: Bearer <key>
 *   { "positions": [{ "device_id": "...", "recorded_at": "ISO-8601", "lat": -0.72, "lng": 37.15,
 *                     "speed_kph": 42, "heading": 180, "ignition": true }] }
 *
 * The key is never stored in Church OS: Settings > Integrations > Vehicle
 * tracking holds only a reference to it (env://NAME in this build; a vault
 * reference once a secrets manager is wired). Positions are append-only and
 * idempotent: the same device + timestamp is accepted once.
 */

const MAX_BODY = 256 * 1024;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const Body = z.object({
  positions: z.array(z.object({
    device_id: z.string().regex(/^[A-Za-z0-9_.:\-]{3,64}$/),
    recorded_at: z.string().datetime({ offset: true }),
    lat: z.number().min(-90).max(90),
    lng: z.number().min(-180).max(180),
    speed_kph: z.number().min(0).max(400).nullish(),
    heading: z.number().int().min(0).max(359).nullish(),
    ignition: z.boolean().nullish(),
  })).min(1).max(500),
});

const sha = (s: string) => createHash("sha256").update(s).digest();

function resolveSecret(ref: string | null): string | null | "unsupported" {
  if (!ref) return null;
  const m = TRACKING_CREDENTIAL_REF.exec(ref);
  if (!m) return "unsupported";
  return process.env[m[1]] || null;
}

const deny = (status: number, error: string) => Response.json({ error }, { status });

export async function POST(req: Request) {
  const tenantId = req.headers.get("x-churchos-tenant") ?? "";
  const auth = req.headers.get("authorization") ?? "";
  if (!UUID.test(tenantId) || !auth.startsWith("Bearer ")) return deny(401, "Missing tenant or bearer key.");
  if (Number(req.headers.get("content-length") ?? 0) > MAX_BODY) return deny(413, "At most 256 KB per request.");

  const text = await req.text();
  if (text.length > MAX_BODY) return deny(413, "At most 256 KB per request.");

  return withTenant({ tenantId }, async (tx) => {
    const [integ] = await tx<{ id: string; status: string; credential_ref: string | null }[]>`
      SELECT id, status, credential_ref FROM integrations WHERE kind = 'vehicle_tracking'`;
    if (!integ || integ.status !== "active") return deny(401, "Vehicle tracking is not active for this diocese.");
    const secret = resolveSecret(integ.credential_ref);
    if (secret === "unsupported") return deny(503, "This credential reference cannot be resolved by this deployment.");
    if (!secret || !timingSafeEqual(sha(secret), sha(auth.slice(7)))) {
      await audit(tx, { action: "fleet.tracking.ingest", entityType: "integrations", entityId: integ.id, outcome: "denied",
        details: { reason: "bad key" } });
      return deny(401, "Invalid key.");
    }

    let body: z.infer<typeof Body>;
    try {
      body = Body.parse(JSON.parse(text));
    } catch {
      await tx`UPDATE integrations SET last_error = 'Rejected a malformed position batch', last_error_at = now() WHERE id = ${integ.id}`;
      return deny(400, "Body must be { positions: [...] } with device_id, recorded_at, lat, lng (max 500).");
    }

    const devices = [...new Set(body.positions.map((p) => p.device_id))];
    const map = new Map((await tx<{ id: string; tracker_device_id: string }[]>`
      SELECT id, tracker_device_id FROM vehicles WHERE tracker_device_id = ANY(${devices})`).map((r) => [r.tracker_device_id, r.id]));
    const latest = Date.now() + 5 * 60_000;
    let accepted = 0, duplicates = 0, rejected = 0;
    const unknown = new Set<string>();
    for (const p of body.positions) {
      const vehicleId = map.get(p.device_id);
      if (!vehicleId) { unknown.add(p.device_id); continue; }
      if (Date.parse(p.recorded_at) > latest) { rejected++; continue; }
      const r = await tx`
        INSERT INTO vehicle_positions (tenant_id, vehicle_id, recorded_at, lat, lng, speed_kph, heading, ignition, source)
        VALUES (app_tenant_id(), ${vehicleId}, ${p.recorded_at}, ${p.lat}, ${p.lng}, ${p.speed_kph ?? null}, ${p.heading ?? null},
                ${p.ignition ?? null}, 'api')
        ON CONFLICT (vehicle_id, recorded_at) DO NOTHING RETURNING id`;
      if (r.length) accepted++; else duplicates++;
    }
    await tx`UPDATE integrations SET last_success_at = now() WHERE id = ${integ.id}`;
    return Response.json({ accepted, duplicates, rejected_future: rejected, unknown_devices: [...unknown] });
  });
}
