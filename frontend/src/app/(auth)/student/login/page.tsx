import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { preconnect, prefetchDNS } from "react-dom";
import { AlertTriangle, CalendarCheck, IdCard, QrCode, ShieldCheck } from "lucide-react";
import AuthShell from "@/components/AuthShell";
import GoogleSignInButton from "@/components/GoogleSignInButton";
import { googleAuthError } from "@/lib/auth/google";
import { isStaffRole } from "@/lib/auth/permissions";
import { getSessionProfile, onboardingPath } from "@/lib/auth/session";
import { safeNext } from "@/lib/safe-next";
import { getPublishedEvent } from "@/lib/services/events";
import { registrationPhase } from "@/lib/time";

export const metadata: Metadata = { title: "Student log in", robots: { index: false } };

const STEPS = [
  { icon: ShieldCheck, text: "Continue with your UA student Google account" },
  { icon: IdCard, text: "First time? Add your Student ID, section and year level once" },
  { icon: QrCode, text: "Get your QR pass for any event with one tap" },
];

/** The single student entry: sign-in and registration are the same Google flow. */
export default async function StudentLoginPage({ searchParams }: { searchParams: Promise<{ error?: string; next?: string; event?: string }> }) {
  const { error, next: rawNext, event } = await searchParams;
  const next = safeNext(rawNext);
  const eventId = (event && /^[0-9a-f-]{36}$/i.test(event) ? event : null) ?? next?.match(/^\/me\?register=([0-9a-f-]{36})$/i)?.[1] ?? null;
  const redirectTarget = next ?? (eventId ? `/me?register=${eventId}` : undefined);

  const [session, ev] = await Promise.all([getSessionProfile(), eventId ? getPublishedEvent(eventId) : null]);
  // Already signed in: skip the button and continue where they were headed.
  if (session && !isStaffRole(session.role)) redirect(session.profileComplete ? (redirectTarget ?? "/me") : onboardingPath(eventId));

  // "Continue with Google" goes Supabase -> accounts.google.com: open that connection early too.
  preconnect("https://accounts.google.com");
  prefetchDNS("https://accounts.google.com");

  const openEvent = ev && registrationPhase(ev) === "open" ? ev : null;
  const errorMessage = googleAuthError(error);

  return (
    <AuthShell role="student" title="Student log in" subtitle="New or returning — one button signs you in and sets up your account.">
      {errorMessage && (
        <div role="alert" className="flex items-start gap-2 text-sm text-danger-600 bg-danger-50 border border-danger-500/20 rounded-xl px-3 py-2.5">
          <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" aria-hidden="true" />
          <span>{errorMessage}</span>
        </div>
      )}
      {openEvent && (
        <div className="flex items-start gap-2.5 rounded-2xl border border-brand-200 bg-brand-50 p-3.5 text-sm text-[#23403f]">
          <CalendarCheck className="w-[18px] h-[18px] shrink-0 mt-px text-brand-600" aria-hidden="true" />
          <span className="min-w-0 break-words">
            Registering for <strong>{openEvent.name}</strong>. You&apos;ll get its QR pass right after you sign in.
          </span>
        </div>
      )}
      <GoogleSignInButton next={redirectTarget} />
      <ol aria-label="How it works" className="relative overflow-hidden rounded-2xl border border-brand-100 bg-gradient-to-br from-brand-50 to-white p-4 flex flex-col gap-3">
        <span className="absolute -right-8 -top-8 w-28 h-28 rounded-full bg-mint/20 blur-2xl" aria-hidden="true" />
        {STEPS.map(({ icon: Icon, text }) => (
          <li key={text} className="relative flex items-start gap-3 text-sm text-[#23403f]">
            <span className="w-8 h-8 shrink-0 rounded-xl bg-white ring-1 ring-brand-100 flex items-center justify-center text-brand-600" aria-hidden="true">
              <Icon className="w-4 h-4" />
            </span>
            <span className="min-w-0 pt-1.5 leading-snug">{text}</span>
          </li>
        ))}
      </ol>
    </AuthShell>
  );
}
