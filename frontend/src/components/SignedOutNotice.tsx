"use client";
import { useEffect, useState } from "react";
import { CheckCircle2, X } from "lucide-react";

/** Brief "You've been signed out." toast for `/?signedOut=1`; dismissible and auto-hides. */
export default function SignedOutNotice() {
  const [open, setOpen] = useState(true);

  useEffect(() => {
    // Drop the flag from the URL so a reload or shared link doesn't show the notice again.
    const url = new URL(window.location.href);
    if (url.searchParams.has("signedOut")) {
      url.searchParams.delete("signedOut");
      window.history.replaceState(window.history.state, "", `${url.pathname}${url.search}${url.hash}`);
    }
    const id = setTimeout(() => setOpen(false), 6000);
    return () => clearTimeout(id);
  }, []);

  if (!open) return null;
  return (
    <div
      role="status"
      className="fixed z-30 inset-x-4 sm:inset-x-auto sm:right-6 top-[calc(env(safe-area-inset-top)+4.75rem)] sm:max-w-sm animate-fade-up flex items-center gap-3 rounded-2xl border border-brand-200 bg-white pl-4 pr-1.5 py-1.5 text-sm font-semibold text-ink shadow-lg"
    >
      <CheckCircle2 className="w-5 h-5 shrink-0 text-success-600" aria-hidden="true" />
      <span className="flex-1 min-w-0">You&apos;ve been signed out.</span>
      <button
        type="button"
        onClick={() => setOpen(false)}
        aria-label="Dismiss"
        className="w-11 h-11 shrink-0 rounded-xl inline-flex items-center justify-center text-[#4b6362] hover:bg-brand-50 focus-visible:outline-2 focus-visible:outline-brand-500"
      >
        <X className="w-4 h-4" aria-hidden="true" />
      </button>
    </div>
  );
}
