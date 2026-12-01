import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { getParticipantByAccessToken } from "@/lib/services/registrations";
import { getTokenForCredential } from "@/lib/services/credentials";
import ParticipantClient from "./ParticipantClient";
import { getSessionProfile } from "@/lib/auth/session";

export const dynamic = "force-dynamic";

interface Props {
  params: Promise<{ token: string }>;
  searchParams: Promise<{ from?: string }>;
}

export async function generateMetadata(): Promise<Metadata> {
  return {
    title: "My Attendance – AttendSure",
    robots: { index: false, follow: false },
  };
}

export default async function ParticipantPage({ params, searchParams }: Props) {
  const [{ token }, { from }] = await Promise.all([params, searchParams]);
  // Session lookup runs alongside the pass lookup instead of after it.
  const [view, session] = await Promise.all([getParticipantByAccessToken(token), getSessionProfile()]);
  if (!view) notFound();

  // Re-derive a still-valid time-in token so a reload keeps showing the pass.
  const now = new Date().getTime();
  const timeInCred = view.credentials.find(
    (c) => c.action === "time_in" && !c.used_at && !c.revoked_at && c.expires_at !== null && Date.parse(c.expires_at) > now,
  );
  const timeIn = timeInCred ? { token: getTokenForCredential(timeInCred.id), expiresAt: timeInCred.expires_at! } : null;

  const data = {
    fullName: view.fullName,
    maskedStudentId: view.maskedStudentId,
    referenceCode: view.registration.reference_code,
    section: view.registration.section,
    yearLevel: view.registration.year_level ?? null,
    department: view.registration.department ?? null,
    registrationStatus: view.registration.registration_status,
    registeredAt: view.registration.registered_at,
    event: {
      name: view.event.name,
      venue: view.event.venue,
      starts_at: view.event.starts_at,
      ends_at: view.event.ends_at,
      timezone: view.event.timezone,
      allow_time_in: view.event.allow_time_in,
      allow_time_out: view.event.allow_time_out,
      time_in_qr_ttl_seconds: view.event.time_in_qr_ttl_seconds,
      time_out_qr_ttl_seconds: view.event.time_out_qr_ttl_seconds,
      time_in_opens_at: view.event.time_in_opens_at,
      time_in_closes_at: view.event.time_in_closes_at,
      time_out_opens_at: view.event.time_out_opens_at,
      time_out_closes_at: view.event.time_out_closes_at,
    },
    attendance: {
      timeInAt: view.attendance.time_in_at,
      timeOutAt: view.attendance.time_out_at,
      timeInRef: view.attendance.time_in_ref,
      timeOutRef: view.attendance.time_out_ref,
      status: view.attendance.status,
    },
    credentials: view.credentials.map((c) => ({
      id: c.id,
      action: c.action,
      expiresAt: c.expires_at,
      usedAt: c.used_at,
      revokedAt: c.revoked_at,
    })),
    timeIn,
  };

  // Signed-in students always get a way back to their dashboard.
  const back = from === "me" || session?.role === "student" ? { href: "/me", label: "My dashboard" } : { href: "/#events", label: "Events" };
  return <ParticipantClient data={data} accessToken={token} back={back} />;
}
