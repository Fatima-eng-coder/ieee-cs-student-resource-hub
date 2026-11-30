import type { TicketCounts } from '@/types';
import { gateCard } from './gateUi';

/**
 * "128 / 300 checked in" for the event this phone is working.
 *
 * Counted by the database across every gate, not by this phone, so two entrances see the same
 * number. Cancelled tickets are left out of the total: nobody is expected to arrive on one.
 */
export default function GateCounts({ counts, stale }: { counts: TicketCounts | null; stale: boolean }) {
  if (!counts) {
    return (
      <div role="status" className={`${gateCard} p-4`}>
        <span className="sr-only">Loading the check-in count…</span>
        <div aria-hidden="true" className="animate-pulse">
          <div className="h-8 w-44 rounded-lg bg-white/10" />
          <div className="mt-3 h-2 rounded-full bg-white/10" />
        </div>
      </div>
    );
  }

  const percent = counts.total > 0 ? Math.min(100, Math.round((counts.present / counts.total) * 100)) : 0;

  return (
    <section aria-label="Check-in count" className={`${gateCard} p-4`}>
      <div className="flex items-baseline justify-between gap-3">
        <p className="min-w-0 text-white">
          <span className="font-display text-3xl font-bold tabular-nums">{counts.present}</span>
          <span className="text-lg font-semibold tabular-nums text-white/50"> / {counts.total}</span>
          <span className="ml-1.5 text-sm font-medium text-white/70">checked in</span>
        </p>
        <span className="shrink-0 font-mono text-sm tabular-nums text-white/60">{percent}%</span>
      </div>
      <div
        role="progressbar"
        aria-label="Checked in"
        aria-valuemin={0}
        aria-valuemax={counts.total}
        aria-valuenow={counts.present}
        className="mt-3 h-2 overflow-hidden rounded-full bg-white/10"
      >
        <div className="h-full rounded-full bg-emerald-400 transition-[width] duration-500" style={{ width: `${percent}%` }} />
      </div>
      <p className="mt-2 text-xs text-white/55">
        {counts.pending} still to arrive
        {counts.absent > 0 && ` · ${counts.absent} absent`}
        {counts.cancelled > 0 && ` · ${counts.cancelled} cancelled`}
        {stale && <span className="text-amber-300"> · could not refresh just now</span>}
      </p>
    </section>
  );
}
