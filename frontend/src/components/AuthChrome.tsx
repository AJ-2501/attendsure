"use client";
import dynamic from "next/dynamic";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { BadgeCheck, QrCode, ScanLine } from "lucide-react";
import { Seal } from "@/components/Brand";

const PassScanScene = dynamic(() => import("@/components/PassScanScene"), {
  ssr: false,
  loading: () => <div className="absolute inset-0" aria-hidden="true" />,
});

type Role = "student" | "admin";
const roleOf = (pathname: string): Role => (pathname.startsWith("/login") ? "admin" : "student");

const TAGLINE: Record<Role, string> = {
  student: "Your attendance, assured.",
  admin: "Run every check-in with confidence.",
};

const STEPS = [
  { icon: QrCode, label: "Show pass" },
  { icon: ScanLine, label: "Scan" },
  { icon: BadgeCheck, label: "Timed in" },
];

/** Brand panel: wordmark, role tagline and the animated pass-scan scene. Persists across role switches. */
export function AuthVisual() {
  const role = roleOf(usePathname());
  return (
    <div className="hero-aurora relative overflow-hidden flex flex-col items-center justify-center px-6 sm:px-10 lg:px-12 pt-[calc(1.5rem+env(safe-area-inset-top))] sm:pt-[calc(2.25rem+env(safe-area-inset-top))] pb-11 sm:pb-14 lg:py-14 lg:w-1/2 lg:flex-1 lg:min-h-dvh">
      <Link href="/" prefetch={true} className="inline-flex items-center gap-3 rounded-2xl focus-visible:outline-mint" aria-label="AttendSure home">
        <Seal className="w-14 h-14 lg:w-16 lg:h-16 ring-2 ring-white/15" priority />
        <span className="text-[28px] lg:text-[34px] font-extrabold tracking-tight text-white">
          Attend<span className="text-gradient-seal">Sure</span>
        </span>
      </Link>
      <p key={role} className="animate-fade-up mt-2 text-[15px] lg:text-lg text-[#b5d3d0] text-center">
        {TAGLINE[role]}
      </p>

      <div className="relative w-full max-w-[540px] h-[170px] min-[400px]:h-[200px] sm:h-[300px] lg:h-[460px] mt-2 lg:mt-4" aria-hidden="true">
        <div className="absolute left-1/2 top-1/2 -translate-x-1/2 -translate-y-1/2 w-[62%] aspect-square rounded-full bg-[radial-gradient(circle,rgb(94_234_212/0.16),rgb(227_201_140/0.06)_45%,transparent_70%)] blur-2xl" />
        <PassScanScene className="absolute inset-0" />
      </div>

      <ol className="hidden sm:flex items-center gap-2 lg:gap-3 mt-1" aria-label="How check-in works">
        {STEPS.map(({ icon: Icon, label }, i) => (
          <li key={label} className="flex items-center gap-2 lg:gap-3">
            {i > 0 && <span className="w-6 lg:w-10 h-px bg-gradient-to-r from-mint/10 via-mint/50 to-mint/10" aria-hidden="true" />}
            <span className="glass-chip !py-2 !px-3 !rounded-full text-[13px] font-semibold">
              <Icon className="w-4 h-4 text-mint" aria-hidden="true" /> {label}
            </span>
          </li>
        ))}
      </ol>
    </div>
  );
}

/** Re-plays the entrance animation cleanly on route change. */
export function AuthStage({ children }: { children: React.ReactNode }) {
  const pathname = usePathname();
  return (
    <div key={pathname} className="auth-stagger flex flex-col gap-5 animate-fade-up">
      {children}
    </div>
  );
}
