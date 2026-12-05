import type { Metadata } from "next";
import { notFound } from "next/navigation";
import Link from "next/link";
import { clsx } from "clsx";
import { ArrowLeft, KeyRound, Lock } from "lucide-react";
import { requirePagePermission } from "@/lib/auth/session";
import { can } from "@/lib/auth/permissions";
import { createAdminClient } from "@/lib/supabase/server";
import { envelopePreview } from "@/lib/redact";
import { getCredentialStatus } from "@/lib/services/credentials";
import { formatInZone } from "@/lib/time";
import type { AttendanceRow, EventRow, RegistrationRow } from "@/lib/types";

export const metadata: Metadata = { title: "Participant" };

interface Props {
  params: Promise<{ id: string }>;
}

const STATUS_LABEL: Record<string, string> = { absent: "Not arrived", checked_in: "Timed in", completed: "Completed", cancelled: "Cancelled" };

const STATUS_CLASS: Record<string, string> = {
  absent: "badge-gray",
  checked_in: "badge-blue",
  completed: "badge-green",
  cancelled: "badge-red",
};

export default async function ParticipantDetailPage({ params }: Props) {
  const [staff, { id }] = await Promise.all([requirePagePermission("participants.view"), params]);
  if (!/^[0-9a-f-]{36}$/i.test(id)) notFound();

  // One parallel batch: registration (with its event embedded), attendance and credentials all key off the id.
  const db = createAdminClient();
  const [{ data: row }, { data: att }, credentials] = await Promise.all([
    db.from("registrations").select("*, events(*)").eq("id", id).maybeSingle<RegistrationRow & { events: EventRow | null }>(),
    db.from("attendance_records").select("time_in_at, time_out_at, status").eq("registration_id", id).maybeSingle<Pick<AttendanceRow, "time_in_at" | "time_out_at" | "status">>(),
    getCredentialStatus(id),
  ]);
  if (!row) notFound();
  const { events: event, ...reg } = row;
  const tz = event?.timezone ?? "UTC";

  // Identity stays encrypted here; only the audited CSV export reveals it.
  const encrypted = (value: string, label: string) => (
    <span className="inline-flex items-center gap-1.5 min-w-0 text-slate-600" title={`${label} is encrypted (3DES)`}>
      <Lock className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
      <span className="sr-only">Encrypted:</span>
      <span className="font-mono text-xs truncate">{envelopePreview(value)}</span>
    </span>
  );
  const canDecrypt = can(staff.role, "records.decrypt");

  const status = reg.registration_status === "cancelled" ? "cancelled" : (att?.status ?? "absent");
  const rows: [string, React.ReactNode][] = [
    ["Event", event?.name ?? "—"],
    ["Name", encrypted(reg.participant_name_encrypted, "Name")],
    ["Student ID", encrypted(reg.student_id_encrypted, "Student ID")],
    ["Section", reg.section],
    ["Year Level", reg.year_level ?? "—"],
    ["Department", reg.department ?? "—"],
    ["Registered", formatInZone(reg.registered_at, tz)],
    ["Time In", formatInZone(att?.time_in_at, tz)],
    ["Time Out", formatInZone(att?.time_out_at, tz)],
  ];
  if (reg.cancelled_reason) rows.push(["Cancellation Reason", reg.cancelled_reason]);

  return (
    <div className="space-y-6 animate-fade-up max-w-2xl">
      <Link href={`/admin/participants?event=${reg.event_id}`} prefetch={true} className="inline-flex items-center gap-1 text-sm font-semibold text-brand-600 hover:underline">
        <ArrowLeft className="w-4 h-4" /> Back to participants
      </Link>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 min-w-0">
        <h1 className="text-xl sm:text-2xl font-bold font-mono text-slate-900 break-words min-w-0">{reg.reference_code}</h1>
        <span className={clsx("badge", STATUS_CLASS[status] ?? "badge-gray")}>{STATUS_LABEL[status] ?? status}</span>
      </div>

      <div className="card p-4 sm:p-6">
        <dl className="grid grid-cols-[max-content_minmax(0,1fr)] gap-x-4 sm:gap-x-6 gap-y-3 text-sm">
          {rows.map(([label, value]) => (
            <div key={label} className="contents">
              <dt className="text-slate-500">{label}</dt>
              <dd className="text-slate-900 min-w-0 break-words">{value}</dd>
            </div>
          ))}
        </dl>
        <p className="mt-4 pt-4 border-t border-slate-100 flex items-start gap-2 text-xs text-slate-500">
          <KeyRound className="w-4 h-4 shrink-0 text-brand-600" aria-hidden="true" />
          <span>
            Name and student ID are stored encrypted.{" "}
            {canDecrypt
              ? "They are revealed only in the audited CSV export on the Attendance page."
              : "Only admins with decrypt access can reveal them, in the audited CSV export."}
          </span>
        </p>
      </div>

      <div className="card overflow-hidden">
        <div className="px-4 py-3 border-b border-slate-100 font-medium text-slate-900">QR Credentials</div>
        {/* Phone: stacked credentials */}
        <ul className="sm:hidden divide-y divide-[#eef4f3]">
          {credentials.length === 0 && <li className="py-8 text-center text-sm text-slate-400">No credentials issued.</li>}
          {credentials.map((c) => (
            <li key={c.id} className="px-4 py-3 flex flex-col gap-1 text-sm min-w-0">
              <div className="flex items-center justify-between gap-2">
                <span className="font-semibold text-slate-900 capitalize">{c.action.replace("_", " ")}</span>
                <span className={c.revoked_at ? "badge badge-red" : c.used_at ? "badge badge-gray" : "badge badge-green"}>
                  {c.revoked_at ? "Revoked" : c.used_at ? "Used" : "Active"}
                </span>
              </div>
              <p className="text-xs text-slate-500">Issued {formatInZone(c.created_at, tz)}</p>
              <p className="text-xs text-slate-500">{c.used_at ? `Used ${formatInZone(c.used_at, tz)}` : `Expires ${formatInZone(c.expires_at, tz)}`}</p>
            </li>
          ))}
        </ul>
        {/* Tablet & desktop: table */}
        <div className="hidden sm:block overflow-x-auto">
          <table className="table-auto w-full">
            <thead>
              <tr>
                <th>Action</th>
                <th>Issued</th>
                <th>Expires</th>
                <th>State</th>
              </tr>
            </thead>
            <tbody>
              {credentials.length === 0 && (
                <tr><td colSpan={4} className="py-8 text-center text-slate-400">No credentials issued.</td></tr>
              )}
              {credentials.map((c) => (
                <tr key={c.id}>
                  <td className="text-sm">{c.action.replace("_", " ")}</td>
                  <td className="text-xs text-slate-500">{formatInZone(c.created_at, tz)}</td>
                  <td className="text-xs text-slate-500">{formatInZone(c.expires_at, tz)}</td>
                  <td className="text-xs">
                    {c.revoked_at ? "Revoked" : c.used_at ? `Used ${formatInZone(c.used_at, tz)}` : "Active"}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}
