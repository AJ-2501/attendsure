import { redirect } from "next/navigation";

export const dynamic = "force-dynamic";

/** Legacy URL: sign-up and sign-in are one Google flow now. Keep the event / destination the link carried. */
export default async function StudentSignupPage({ searchParams }: { searchParams: Promise<{ event?: string; next?: string; error?: string }> }) {
  const { event, next, error } = await searchParams;
  const qs = new URLSearchParams();
  if (event && /^[0-9a-f-]{36}$/i.test(event)) qs.set("event", event);
  if (next) qs.set("next", next);
  if (error) qs.set("error", error);
  redirect(`/student/login${qs.size ? `?${qs}` : ""}`);
}
