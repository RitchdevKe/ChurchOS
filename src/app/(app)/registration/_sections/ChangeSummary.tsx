import type { ChangeRow } from "@/lib/registry/queries";

const HIDE = new Set(["id", "created_at", "updated_at", "created_by", "updated_by"]);

function show(v: unknown): string {
  if (v === null || v === undefined || v === "") return "empty";
  if (typeof v === "string") return /^[0-9a-f]{8}-[0-9a-f-]{27}$/i.test(v) ? v.slice(0, 8) : v.length > 60 ? v.slice(0, 57) + "..." : v;
  if (typeof v === "object") return JSON.stringify(v).slice(0, 60);
  return String(v);
}

const label = (k: string) => k.replace(/_id$/, "").replace(/_/g, " ");

/** One change-log entry in plain words: what was added, or which fields changed from what to what. */
export function ChangeSummary({ change }: { change: ChangeRow }) {
  const entries = Object.entries(change.changes).filter(([k]) => !HIDE.has(k));
  if (change.op === "U") {
    return (
      <ul className="space-y-0.5 text-xs">
        {entries.slice(0, 6).map(([k, v]) => {
          const [from, to] = v as [unknown, unknown];
          return <li key={k}><span className="font-bold text-ocean">{label(k)}</span>: <span className="text-ink/50 line-through">{show(from)}</span> → {show(to)}</li>;
        })}
        {entries.length > 6 && <li className="text-ink/50">and {entries.length - 6} more</li>}
      </ul>
    );
  }
  const brief = entries.filter(([, v]) => v !== null && v !== "" && typeof v !== "object").slice(0, 4);
  return (
    <p className="text-xs">
      <span className={`mr-1 font-bold ${change.op === "D" ? "text-red-700" : "text-ocean"}`}>{change.op === "I" ? "Added" : "Removed"}</span>
      {brief.map(([k, v]) => `${label(k)} ${show(v)}`).join(" · ")}
    </p>
  );
}
