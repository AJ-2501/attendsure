import { createClient } from "@/lib/supabase/client";

/**
 * Full sign-out for the browser: revoke the session client-side and server-side (cookies) in
 * parallel, wipe per-tab and Supabase-owned storage, then hard-navigate so no signed-in
 * router cache or prefetched payload survives into the next session.
 */
export async function signOutEverywhere(redirectTo: string) {
  await Promise.allSettled([
    createClient().auth.signOut(),
    fetch("/api/auth/signout", { method: "POST", credentials: "same-origin" }),
  ]);
  try {
    sessionStorage.clear();
    for (const key of Object.keys(localStorage)) {
      if (key.startsWith("sb-")) localStorage.removeItem(key);
    }
  } catch {
    // Storage can be blocked (private mode, site-data settings): the cookies are already cleared.
  }
  window.location.replace(redirectTo);
}
