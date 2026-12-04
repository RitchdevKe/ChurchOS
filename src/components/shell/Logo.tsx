/** Original Church OS mark: a cross with a mint accent, in a rounded tile or a circle. */
export function Logo({ size = 40, round = false }: { size?: number; round?: boolean }) {
  return (
    <svg width={size} height={size} viewBox="0 0 40 40" aria-hidden="true">
      {round ? <circle cx="20" cy="20" r="19" fill="#FFFFFF" /> : <rect x="1" y="1" width="38" height="38" rx="10" fill="#FFFFFF" />}
      <rect x="17.5" y="8" width="5" height="24" rx="1.5" fill="#174A7C" />
      <rect x="11" y="14" width="18" height="5" rx="1.5" fill="#174A7C" />
      <circle cx={round ? 28 : 30} cy={round ? 28 : 30} r="4" fill="#2FD3A0" />
    </svg>
  );
}
