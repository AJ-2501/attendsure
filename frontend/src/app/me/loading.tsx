import { Logo } from "@/components/Brand";

/** Instant shell for /me: links here (e.g. "Back to my dashboard") paint this while the dashboard renders. */
export default function MeLoading() {
  return (
    <div className="min-h-dvh flex flex-col" aria-busy="true" aria-label="Loading your dashboard…">
      <header className="bg-ink text-white pt-[env(safe-area-inset-top)]">
        <div className="max-w-3xl mx-auto px-4 h-16 flex items-center">
          <Logo size="sm" tone="dark" />
        </div>
        <div className="max-w-3xl mx-auto px-4 pt-2 pb-12 animate-pulse">
          <p className="text-sm text-[#a7c9c6]">My attendance</p>
          <div className="h-7 w-40 mt-1 rounded-lg bg-white/15" />
          <div className="h-4 w-32 mt-2 rounded-md bg-white/10" />
        </div>
      </header>
      <main className="flex-1 w-full max-w-3xl mx-auto px-4 -mt-8 mb-12 flex flex-col gap-5 animate-pulse">
        <div className="card p-6 h-64 bg-white border border-[#dce7e5]" />
        <div className="card p-6 h-32 bg-white border border-[#dce7e5]" />
      </main>
    </div>
  );
}
