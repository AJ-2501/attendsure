import type { Metadata } from "next";
import { Suspense } from "react";
import { preconnect, prefetchDNS } from "react-dom";
import { getLandingEvents, toPublicEvent } from "@/lib/services/events";
import { effectiveStatus, registrationPhase } from "@/lib/time";
import Link from "next/link";
import Image from "next/image";
import { ArrowRight, QrCode, ScanLine, ShieldCheck, UserRound } from "lucide-react";
import { Logo } from "@/components/Brand";
import SealScene from "@/components/SealScene";
import EventBrowser, { type EventItem } from "@/components/EventBrowser";
import JumpToEvents from "@/components/JumpToEvents";
import { StudentLoginButton } from "@/components/GoogleSignInButton";
import SignedOutNotice from "@/components/SignedOutNotice";
import { getSessionProfile } from "@/lib/auth/session";
import { isStaffRole } from "@/lib/auth/permissions";
import SiteFooter from "@/components/SiteFooter";

// Event status depends on the current time and new events must appear immediately.
export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "AttendSure – College of Nursing and Pharmacy Attendance",
  description: "Register for College of Nursing and Pharmacy events and get your personal QR attendance pass with AttendSure.",
};

export default async function HomePage({ searchParams }: { searchParams: Promise<{ signedOut?: string }> }) {
  const now = new Date();
  // Keep past events from the last 60 days only, so the "Past" tab stays relevant.
  const cutoff = now.getTime() - 60 * 86_400_000;
  // Cached for a few seconds and purged when events change; event status below is still computed per request.
  // Independent: fetch in parallel. Anonymous visitors cost no extra round-trip (no sb-* cookie, no lookup).
  const [{ events, registered }, session, { signedOut }] = await Promise.all([getLandingEvents(), getSessionProfile(), searchParams]);
  const signedInStudent = session !== null && !isStaffRole(session.role);
  const items: EventItem[] = events
    .filter((e) => Date.parse(e.ends_at) >= cutoff)
    .map((e) => ({ event: toPublicEvent(e), status: effectiveStatus(e, now), regPhase: registrationPhase(e, now), registered: registered[e.id] ?? 0 }));
  const openCount = items.filter((i) => i.regPhase === "open" && i.status !== "completed").length;

  // "Student Log In" goes Supabase -> accounts.google.com: open that connection early (signed-out visitors only).
  if (!signedInStudent) {
    preconnect("https://accounts.google.com");
    prefetchDNS("https://accounts.google.com");
  }

  return (
    <div className="min-h-dvh flex flex-col">
      <header className="seal-hairline sticky top-0 z-20 bg-white/80 backdrop-blur-md pt-[env(safe-area-inset-top)]">
        <div className="max-w-6xl mx-auto px-4 sm:px-6 h-16 flex items-center justify-between">
          <Logo size="sm" />
        </div>
      </header>

      {signedOut === "1" && !signedInStudent && <SignedOutNotice />}

      <section className="hero-aurora hero-photo relative text-white overflow-hidden">
        {/* Campus photo: high-res, centered focal point on mobile, wide architectural view on desktop */}
        <Image
          src="/images/campus-hero.jpg"
          alt=""
          fill
          priority
          quality={75}
          sizes="(min-width: 1536px) 1536px, 100vw"
          className="absolute inset-0 object-cover object-[50%_60%] lg:object-center select-none pointer-events-none"
        />
        {/* Contrast scrim: dark emerald-teal gradient for text clarity and focus */}
        <div className="hero-photo-scrim absolute inset-0 pointer-events-none" aria-hidden="true" />
        <div className="relative z-10 max-w-6xl mx-auto px-4 sm:px-6 pt-10 pb-8 sm:pt-16 sm:pb-12 grid lg:grid-cols-[1.15fr_1fr] gap-6 items-center">
          <div className="flex flex-col gap-4 animate-fade-up">
            <p className="seal-pill self-start inline-flex items-center gap-2 rounded-full px-3 py-1 text-[12px] font-bold tracking-[0.08em] uppercase text-white">
              <span className="live-dot w-1.5 h-1.5 rounded-full bg-seal-green-glow" aria-hidden="true" />
              College of Nursing and Pharmacy
            </p>
            <h1 className="text-[30px] sm:text-5xl lg:text-[50px] font-extrabold leading-[1.1] tracking-tight text-balance">
              Register once.
              <br />
              <span className="text-gradient-seal">Check in with one scan.</span>
            </h1>
            <p className="text-[15px] sm:text-lg leading-relaxed text-[#b5d3d0] max-w-lg">
              Pick an event, get your personal QR pass, and show it at the door.
            </p>
            <div className="grid grid-cols-1 min-[400px]:grid-cols-2 sm:flex sm:flex-wrap gap-3 mt-1">
              {signedInStudent ? (
                <Link href="/me" prefetch={true} className="btn-primary btn-lg min-[400px]:max-sm:col-span-2 shadow-[0_10px_30px_-10px_rgb(45_212_191/0.7)]">
                  <UserRound className="w-5 h-5" aria-hidden="true" /> Go to My Attendance <ArrowRight className="w-4 h-4" aria-hidden="true" />
                </Link>
              ) : (
                <StudentLoginButton className="btn-primary btn-lg shadow-[0_10px_30px_-10px_rgb(45_212_191/0.7)]" />
              )}
              <Link
                href="/login"
                prefetch={true}
                aria-label="Admin log in for event staff"
                className="btn btn-lg border border-white/20 bg-white/5 text-white hover:bg-white/10 backdrop-blur"
              >
                <ShieldCheck className="w-5 h-5" aria-hidden="true" /> Admin Log In
              </Link>
            </div>
            {openCount > 0 && (
              <JumpToEvents filter="open" className="self-start text-sm font-semibold text-mint hover:underline underline-offset-4 min-h-11 inline-flex items-center">
                {openCount} event{openCount === 1 ? "" : "s"} open for registration →
              </JumpToEvents>
            )}
            <ol aria-label="How it works" className="mt-2 pt-4 border-t border-white/10 grid grid-cols-3 gap-2 sm:gap-4 max-w-lg">
              {[
                { icon: UserRound, step: "Register", hint: "Pick an event" },
                { icon: QrCode, step: "Get your pass", hint: "QR on your dashboard" },
                { icon: ScanLine, step: "Scan in", hint: "Show it at the door" },
              ].map(({ icon: Icon, step, hint }, i) => (
                <li key={step} className="flex flex-col gap-2 min-w-0">
                  <span className="flex items-center gap-2">
                    <span className="w-9 h-9 shrink-0 rounded-xl bg-mint/15 text-mint flex items-center justify-center">
                      <Icon className="w-[18px] h-[18px]" aria-hidden="true" />
                    </span>
                    <span className="text-[11px] font-bold tracking-[0.08em] text-white/40" aria-hidden="true">0{i + 1}</span>
                  </span>
                  <span className="flex flex-col leading-snug min-w-0">
                    <span className="text-sm font-bold text-white">{step}</span>
                    <span className="text-[12px] text-[#9fc2bf] text-pretty">{hint}</span>
                  </span>
                </li>
              ))}
            </ol>
          </div>

          {/* Decorative: 3D CONP seal medallion with floating pass/check-in chips */}
          <div className="relative h-[340px] sm:h-[420px] lg:h-[480px]" aria-hidden="true">
            <div className="absolute left-1/2 top-1/2 -translate-x-1/2 -translate-y-1/2 w-[70%] max-w-[360px] aspect-square rounded-full bg-[radial-gradient(circle,rgb(208_176_242/0.22),rgb(127_220_171/0.10)_45%,transparent_70%)] blur-2xl" />
            <SealScene className="absolute inset-0" />
            <div className="glass-chip float-soft absolute left-0 lg:left-[2%] top-[3%] sm:top-[10%]">
              <span className="w-9 h-9 rounded-xl bg-[#e3c98c]/15 text-[#e3c98c] flex items-center justify-center"><QrCode className="w-5 h-5" /></span>
              <span className="flex flex-col leading-tight">
                <span className="text-[11px] text-[#9fc2bf]">Your pass</span>
                <span className="text-sm font-bold">QR ready</span>
              </span>
            </div>
            <div className="glass-chip float-soft absolute right-0 lg:right-[2%] bottom-[3%] sm:bottom-[10%] [animation-delay:-3s]">
              <span className="w-9 h-9 rounded-xl bg-mint/15 text-mint flex items-center justify-center"><ScanLine className="w-5 h-5" /></span>
              <span className="flex flex-col leading-tight">
                <span className="text-[11px] text-[#9fc2bf]">At the door</span>
                <span className="text-sm font-bold">Timed in</span>
              </span>
            </div>
          </div>
        </div>
      </section>

      <main className="flex-1 w-full max-w-6xl mx-auto px-4 sm:px-6 py-8 sm:py-12 pb-12 sm:pb-16">
        <div className="mb-5 flex flex-col gap-1">
          <p className="self-start text-xs font-bold tracking-[0.08em] uppercase text-gradient-seal-ink">Calendar</p>
          <h2 id="events" tabIndex={-1} className="scroll-mt-24 outline-none text-2xl sm:text-3xl font-extrabold tracking-tight text-ink">Events</h2>
          <p className="text-sm sm:text-[15px] text-[#4b6362]">Browse College of Nursing and Pharmacy events.</p>
        </div>
        <Suspense fallback={<div className="card h-40 animate-pulse" />}>
          <EventBrowser items={items} />
        </Suspense>
      </main>
      <SiteFooter />
    </div>
  );
}
