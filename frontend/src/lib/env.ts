import "server-only";

function required(name: string): string {
  const v = process.env[name];
  if (!v) throw new Error(`Missing required environment variable ${name}`);
  return v;
}

export const env = {
  get supabaseUrl() {
    return required("NEXT_PUBLIC_SUPABASE_URL");
  },
  get supabaseAnonKey() {
    return required("NEXT_PUBLIC_SUPABASE_ANON_KEY");
  },
  get appUrl() {
    return process.env.APP_URL ?? "http://localhost:3000";
  },
};

export function serverEnv() {
  return {
    serviceRoleKey: required("SUPABASE_SERVICE_ROLE_KEY"),
    schoolEmailDomain: process.env.SCHOOL_EMAIL_DOMAIN || null,
  };
}

/**
 * Verified PDF exports: a direct Google OAuth client (separate from Supabase Auth, so the admin's session is
 * untouched) and Resend for emailing the one-time access code. Read lazily: only the export routes need them.
 */
export function exportVerifyEnv() {
  return {
    googleClientId: process.env.GOOGLE_OAUTH_CLIENT_ID || null,
    googleClientSecret: process.env.GOOGLE_OAUTH_CLIENT_SECRET || null,
    resendApiKey: process.env.RESEND_API_KEY || null,
    emailFrom: process.env.EXPORT_EMAIL_FROM || "AttendSure <onboarding@resend.dev>",
    // Students may verify while testing; set "false" so only staff/faculty @ua.edu.ph accounts can.
    allowStudentEmails: (process.env.EXPORT_ALLOW_STUDENT_EMAILS ?? "true").trim().toLowerCase() !== "false",
    isProduction: process.env.NODE_ENV === "production",
  };
}
