import { CircleDashed, UserCheck, Users, UserX, type LucideIcon } from 'lucide-react';
import type { TicketCounts } from '@/types';

/**
 * The desk's headline numbers and the attendance bar.
 *
 * Not AdminMetricCard: that one counts up from zero whenever its value changes, which is right for
 * a dashboard opened once and wrong here, where the numbers change with every scan at the gate --
 * the whole row would restart its count each time somebody walked in.
 */

const TONE = {
  orange: 'bg-ieee-orange/10 text-ieee-orange',
  emerald: 'bg-emerald-100 text-emerald-700',
  slate: 'bg-slate-100 text-slate-600',
  rose: 'bg-rose-100 text-rose-700',
} as const;

function Metric({
  label,
  value,
  icon: MetricIcon,
  tone,
  hint,
}: {
  label: string;
  value: number;
  icon: LucideIcon;
  tone: keyof typeof TONE;
  hint?: string;
}) {
  return (
    <div className="relative overflow-hidden rounded-2xl border border-black/5 bg-white p-4 shadow-[0_8px_30px_rgba(10,10,12,0.05)] sm:p-5">
      <div className="flex items-start justify-between gap-2">
        <span className="font-mono text-[11px] font-medium uppercase tracking-wide text-slate-500">{label}</span>
        <span className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-xl sm:h-9 sm:w-9 ${TONE[tone]}`}>
          <MetricIcon className="h-4 w-4 sm:h-5 sm:w-5" />
        </span>
      </div>
      <p className="mt-2 font-display text-2xl font-bold tabular-nums text-slate-900 sm:mt-3 sm:text-3xl">{value}</p>
      {hint && <p className="mt-0.5 text-[11px] text-slate-400">{hint}</p>}
    </div>
  );
}

export default function TicketMetrics({ counts }: { counts: TicketCounts }) {
  const registered = counts.total;
  const share = (part: number) => (registered > 0 ? (part / registered) * 100 : 0);
  const attendance = Math.round(share(counts.present));

  return (
    <section aria-label="Attendance" className="space-y-3">
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Metric
          label="Registered"
          value={registered}
          icon={Users}
          tone="orange"
          hint={counts.cancelled > 0 ? `${counts.cancelled} cancelled not counted` : undefined}
        />
        <Metric label="Present" value={counts.present} icon={UserCheck} tone="emerald" />
        <Metric label="Not checked in" value={counts.pending} icon={CircleDashed} tone="slate" />
        <Metric label="Absent" value={counts.absent} icon={UserX} tone="rose" />
      </div>

      <div className="rounded-2xl border border-black/5 bg-white p-4 shadow-[0_8px_30px_rgba(10,10,12,0.05)]">
        <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
          <span className="font-display text-sm font-bold text-slate-900">Attendance</span>
          <span className="text-sm text-slate-500">
            <span className="font-display text-lg font-bold text-slate-900">{attendance}%</span> · {counts.present} of{' '}
            {registered} checked in
          </span>
        </div>
        <div
          role="progressbar"
          aria-label="Share of registered people checked in"
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={attendance}
          aria-valuetext={`${attendance}% — ${counts.present} of ${registered} checked in`}
          className="mt-3 flex h-3 overflow-hidden rounded-full bg-slate-100"
        >
          <div className="h-full bg-emerald-500 transition-[width] duration-500" style={{ width: `${share(counts.present)}%` }} />
          <div className="h-full bg-rose-400 transition-[width] duration-500" style={{ width: `${share(counts.absent)}%` }} />
        </div>
        <div className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-[11px] text-slate-500" aria-hidden="true">
          <span className="inline-flex items-center gap-1.5">
            <span className="h-2 w-2 rounded-full bg-emerald-500" /> Present
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span className="h-2 w-2 rounded-full bg-rose-400" /> Absent
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span className="h-2 w-2 rounded-full bg-slate-200" /> Not checked in
          </span>
        </div>
      </div>
    </section>
  );
}
