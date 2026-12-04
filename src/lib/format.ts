/** Money display helpers. Amounts are KES; compact form for charts and tiles. */
export function kes(n: number, compact = true) {
  if (!compact) return `KES ${Math.round(n).toLocaleString("en-KE")}`;
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(2)}M`;
  if (n >= 1_000) return `${Math.round(n / 1_000)}k`;
  return String(Math.round(n));
}
