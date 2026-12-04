import { Logo } from "@/components/shell/Logo";

export function AuthFrame({ title, subtitle, children }: { title: string; subtitle?: string; children: React.ReactNode }) {
  return (
    <main className="grid min-h-screen place-items-center bg-ice px-4 py-10">
      <div className="w-full max-w-md overflow-hidden rounded-3xl border-2 border-ocean bg-white shadow-xl shadow-ocean/10">
        <div className="flex items-center gap-3 rounded-b-3xl border-b-[5px] border-ocean bg-ocean-900 px-6 py-5 text-white">
          <Logo size={44} />
          <div>
            <div className="text-lg font-black tracking-[0.25em]">CHURCH <span className="text-mint">OS</span></div>
            <div className="text-xs text-ice/70">Diocesan finance & administration</div>
          </div>
        </div>
        <div className="p-6">
          <h1 className="text-xl font-extrabold text-ocean">{title}</h1>
          {subtitle && <p className="mt-1 text-sm text-ink/70">{subtitle}</p>}
          <div className="mt-5">{children}</div>
        </div>
      </div>
    </main>
  );
}
