import type { VehicleRow } from "@/lib/fleet/queries";
import { holderLabel } from "@/lib/fleet/catalog";

/** What the browser map receives: only what the marker and popup show. */
export type MapVehicle = {
  id: string; reg: string; name: string; year: number; status: string; cover: string;
  custodian: string | null; person: string | null;
  lat: number | null; lng: number | null; speed: number | null; ignition: boolean | null; at: string | null;
};

export function toMapVehicle(v: VehicleRow): MapVehicle {
  return {
    id: v.id, reg: v.registration_no, name: `${v.make} ${v.model}`, year: v.year_of_manufacture, status: v.status, cover: v.cover,
    custodian: holderLabel(v), person: v.custodian_person,
    lat: v.lat == null ? null : Number(v.lat), lng: v.lng == null ? null : Number(v.lng),
    speed: v.speed_kph == null ? null : Number(v.speed_kph), ignition: v.ignition,
    at: v.position_at ? new Date(v.position_at).toISOString() : null,
  };
}
