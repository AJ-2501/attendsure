import type { Metadata } from "next";
import { redirect } from "next/navigation";
import AuthShell from "@/components/AuthShell";
import { isStaffRole } from "@/lib/auth/permissions";
import { getAuthDisplayName, getSessionProfile } from "@/lib/auth/session";
import { safeNext } from "@/lib/safe-next";
import { activeSections, verifiedGoogleName } from "@/lib/schemas";
import { getSectionCatalog } from "@/lib/services/sections";
import { getPublishedEvent } from "@/lib/services/events";
import { registrationPhase } from "@/lib/time";
import OnboardingForm from "./OnboardingForm";

export const metadata: Metadata = { title: "Complete registration", robots: { index: false } };
export const dynamic = "force-dynamic";

/** Second half of the Google flow: a new student adds their details once, then lands on their QR pass. */
export default async function OnboardingPage({ searchParams }: { searchParams: Promise<{ event?: string; next?: string }> }) {
  const { event, next: rawNext } = await searchParams;
  const eventId = event && /^[0-9a-f-]{36}$/i.test(event) ? event : null;
  const next = safeNext(rawNext);

  const [session, ev, authName, catalog] = await Promise.all([
    getSessionProfile(),
    eventId ? getPublishedEvent(eventId) : null,
    getAuthDisplayName(),
    getSectionCatalog(),
  ]);
  if (!session) redirect(`/student/login${eventId ? `?event=${eventId}` : ""}`);
  if (isStaffRole(session.role)) redirect("/admin");
  if (session.profileComplete) redirect(eventId ? `/me?register=${eventId}` : (next ?? "/me"));

  const openEvent = ev && registrationPhase(ev) === "open" ? { id: ev.id, name: ev.name } : null;

  return (
    <AuthShell role="student" title="Complete your registration" subtitle="One-time step. After this, signing in with Google takes you straight to your QR passes.">
      <OnboardingForm
        email={session.email}
        googleName={verifiedGoogleName(authName)}
        event={openEvent}
        eventId={eventId}
        next={next}
        sections={activeSections(catalog)}
      />
    </AuthShell>
  );
}
