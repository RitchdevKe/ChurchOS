/** CSV-safe cell: quoted, and formula-leading characters neutralised (CSV injection). */
export function csvCell(v: unknown) {
  let s = v == null ? "" : typeof v === "string" ? v : v instanceof Date ? v.toISOString() : JSON.stringify(v);
  if (/^[=+\-@\t\r]/.test(s)) s = "'" + s;
  return `"${s.replace(/"/g, '""')}"`;
}
