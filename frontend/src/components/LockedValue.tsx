import { clsx } from "clsx";

/**
 * A saved value the student can see but never change (name from Google, bound student ID).
 * Plain text, not a read-only input: nothing to click, focus, select or hover, and no text cursor.
 * Sized like `.input` so it lines up with the editable fields around it.
 */
export default function LockedValue({ value, mono, describedBy, className }: { value: string; mono?: boolean; describedBy?: string; className?: string }) {
  return (
    <div
      aria-describedby={describedBy}
      className={clsx(
        "min-h-12 w-full min-w-0 flex items-center break-words text-base leading-6 bg-[#eef4f3] text-[#23403f] border border-[#dce7e5] rounded-xl px-3.5 py-2.5 pointer-events-none select-none",
        mono && "font-mono",
        className,
      )}
    >
      {value}
    </div>
  );
}
