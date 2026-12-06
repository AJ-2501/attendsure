"use client";
import dynamic from "next/dynamic";
import type { Row } from "./AttendanceBarChart";

// recharts loads in its own chunk; the reserved 220px keeps the card from shifting while it arrives.
const AttendanceBarChart = dynamic(() => import("./AttendanceBarChart"), {
  ssr: false,
  loading: () => <div className="h-[220px]" aria-hidden="true" />,
});

interface Props { departmentData: Row[]; sectionData: Row[]; yearData: Row[]; }

function AttendanceBar({ data, title }: { data: Row[]; title: string }) {
  if (!data.length) return null;
  return (
    <section className="card p-5" aria-label={title}>
      <h3 className="font-semibold text-slate-700 mb-4">{title}</h3>
      <AttendanceBarChart data={data} />
    </section>
  );
}

export default function ReportsCharts({ departmentData, sectionData, yearData }: Props) {
  // Broadest grouping first: college, then section, then year level.
  return (
    <div className="space-y-6">
      <AttendanceBar data={departmentData} title="By Department" />
      <AttendanceBar data={sectionData} title="By Section" />
      <AttendanceBar data={yearData} title="By Year Level" />
    </div>
  );
}
