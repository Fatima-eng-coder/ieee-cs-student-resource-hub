import { History } from 'lucide-react';
import { formatTicketCode } from '@/config/site';
import { VERDICT_LABEL, VERDICT_TONE, scanTime, type RecentScan } from './gateOutcome';
import { TONE_DOT, TONE_TEXT, gateCard } from './gateUi';

/**
 * This phone's last scans, newest first.
 *
 * Kept in memory only. It is a memory aid for the guard ("did I just let her in?"), not a record:
 * the record is the ticket's own status and its history in the portal, which every gate writes to.
 */
export default function GateRecentScans({ scans }: { scans: RecentScan[] }) {
  return (
    <section aria-labelledby="gate-recent-title" className={gateCard}>
      <h2 id="gate-recent-title" className="flex items-center gap-2 px-4 pt-4 text-sm font-semibold text-white">
        <History className="h-4 w-4 text-white/50" aria-hidden="true" /> Recent scans
        {scans.length > 0 && <span className="font-normal text-white/40">({scans.length})</span>}
      </h2>

      {scans.length === 0 ? (
        <p className="px-4 pb-4 pt-2 text-sm text-white/50">
          Tickets you check on this phone show up here until you close the page.
        </p>
      ) : (
        <ol className="mt-2 divide-y divide-white/5">
          {scans.map((scan) => {
            const tone = VERDICT_TONE[scan.verdict];
            return (
              <li key={scan.id} className="flex items-center gap-3 px-4 py-3">
                <span className={`h-2.5 w-2.5 shrink-0 rounded-full ${TONE_DOT[tone]}`} aria-hidden="true" />
                <div className="min-w-0 flex-1">
                  <p className="truncate text-sm font-medium text-white">{scan.name ?? 'Unknown code'}</p>
                  <p className="font-mono text-[11px] tracking-wider text-white/45">{formatTicketCode(scan.code)}</p>
                </div>
                <div className="shrink-0 text-right">
                  <p className={`text-xs font-semibold ${TONE_TEXT[tone]}`}>{VERDICT_LABEL[scan.verdict]}</p>
                  <p className="text-[11px] tabular-nums text-white/45">
                    <time dateTime={new Date(scan.at).toISOString()}>{scanTime(scan.at)}</time>
                  </p>
                </div>
              </li>
            );
          })}
        </ol>
      )}
    </section>
  );
}
