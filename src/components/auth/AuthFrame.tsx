import { Logo } from "@/components/shell/Logo";

/**
 * Full-screen sign-in frame. Background: a real photo at /login-bg.jpg if one
 * is added to /public, otherwise the original illustration /login-bg.svg.
 */
export function AuthFrame({ title, subtitle, children }: { title: string; subtitle?: string; children: React.ReactNode }) {
  return (
    <main
      className="relative grid min-h-screen place-items-center overflow-hidden bg-ocean-950 bg-cover bg-center px-4 py-10"
      style={{ backgroundImage: "url(/login-bg.jpg), url(/login-bg.svg)" }}
    >
      {/* Ocean wash so the card always reads clearly over any photo */}
      <div aria-hidden className="absolute inset-0 bg-gradient-to-br from-ocean-950/75 via-ocean-900/40 to-ocean-950/70" />

      <div className="relative w-full max-w-[360px]">
        <div className="rounded-[28px] border-2 border-mint/70 bg-ocean-950/80 p-6 text-white shadow-2xl shadow-black/50 backdrop-blur-md">
          <div className="flex flex-col items-center text-center">
            <span className="grid h-[78px] w-[78px] place-items-center rounded-full border-2 border-mint/70 bg-ocean-900 shadow-lg shadow-black/30">
              <Logo size={58} round />
            </span>
            <div className="mt-3 text-xl font-black tracking-[0.28em]">CHURCH <span className="text-mint">OS</span></div>
            <div className="text-[10px] font-semibold uppercase tracking-[0.3em] text-ice/60">Diocese · Parish · Outstation</div>
          </div>

          <div className="mt-5 rounded-2xl border border-ocean bg-gradient-to-r from-ocean to-ocean-700 px-4 py-3.5 text-center">
            <h1 className="text-xl font-extrabold">{title}</h1>
            {subtitle && <p className="mt-1 text-sm text-ice/80">{subtitle}</p>}
          </div>

          <div className="mt-5">{children}</div>

          <p className="mt-6 text-center text-sm text-ice/70">
            Need access? <span className="font-bold text-mint">Contact your diocesan administrator.</span>
          </p>
        </div>
        <p className="mt-5 text-center text-xs text-ice/60">© {new Date().getFullYear()} Church OS · Diocesan finance &amp; administration</p>
      </div>
    </main>
  );
}
