"use client";
import type { RealtimeChannel } from "@supabase/supabase-js";
import { createClient } from "@/lib/supabase/client";

/**
 * Open a Realtime channel as the signed-in user.
 *
 * postgres_changes are filtered by RLS for the token the socket joined with. The browser client loads its
 * session from cookies asynchronously, so a channel subscribed straight away joins with the anon key and
 * RLS silently drops every row (the channel still reports SUBSCRIBED). Load the session and hand its token
 * to Realtime first, and keep it current when the session refreshes.
 *
 * Returns a cleanup function. `build` adds the listeners to the channel; `onStatus` gets "SUBSCRIBED" etc.
 */
export function subscribeAsUser(
  name: string,
  build: (channel: RealtimeChannel) => RealtimeChannel,
  onStatus?: (status: string) => void,
): () => void {
  const supabase = createClient();
  let channel: RealtimeChannel | null = null;
  let closed = false;

  const { data: auth } = supabase.auth.onAuthStateChange((event, session) => {
    if ((event === "TOKEN_REFRESHED" || event === "SIGNED_IN") && session) supabase.realtime.setAuth(session.access_token);
  });

  void supabase.auth.getSession().then(({ data }) => {
    if (closed) return;
    const token = data.session?.access_token;
    if (!token) {
      onStatus?.("NO_SESSION");
      return;
    }
    supabase.realtime.setAuth(token);
    channel = build(supabase.channel(name)).subscribe((status) => onStatus?.(status));
  });

  return () => {
    closed = true;
    auth.subscription.unsubscribe();
    if (channel) void supabase.removeChannel(channel);
  };
}
