import { useEffect, useState } from 'react';
import { ArrowRight, Loader2 } from 'lucide-react';
import AdminEditDrawer from '@/components/admin/AdminEditDrawer';
import { formatTicketCode } from '@/config/site';
import { ticketsService } from '@/services/ticketsService';
import type { Ticket, TicketStatusChange } from '@/types';
import { TicketStatusPill } from './TicketPills';
import { actorLabel, errorBanner, formatWhen, type ActorNames } from './ticketAdmin';

/**
 * Every status change of one ticket, newest first, with who made it -- the answer when someone at
 * the door says "but I was marked present an hour ago".
 */
export default function TicketHistoryDrawer({
  ticket,
  actors,
  onClose,
}: {
  ticket: Ticket | null;
  actors: ActorNames;
  onClose: () => void;
}) {
  // Tagged with the ticket they belong to, so another ticket's log is never shown under this name
  // while the next read is still on its way.
  const [log, setLog] = useState<{ ticketId: string; changes: TicketStatusChange[] } | null>(null);
  const [error, setError] = useState<{ ticketId: string; message: string } | null>(null);
  const ticketId = ticket?.id ?? null;
  // Re-read when the status changes while the drawer is open, which at a busy gate it may well do.
  const status = ticket?.status;

  useEffect(() => {
    if (!ticketId) return;
    let alive = true;
    ticketsService
      .statusLog(ticketId)
      .then((changes) => {
        if (alive) setLog({ ticketId, changes });
      })
      .catch((err: unknown) => {
        if (alive) setError({ ticketId, message: err instanceof Error ? err.message : 'The history could not be read.' });
      });
    return () => {
      alive = false;
    };
  }, [ticketId, status]);

  const changes = log && log.ticketId === ticketId ? log.changes : null;
  const failure = error && error.ticketId === ticketId && !changes ? error.message : null;

  return (
    <AdminEditDrawer
      open={!!ticket}
      title="Status history"
      subtitle={ticket ? `${ticket.attendeeName || 'No name given'} · ${formatTicketCode(ticket.code)}` : undefined}
      onClose={onClose}
    >
      {ticket && (
        <div className="flex flex-col gap-4" aria-live="polite">
          <div className="flex items-center justify-between gap-3 rounded-xl border border-black/5 bg-white px-4 py-3">
            <span className="text-sm font-semibold text-slate-700">Now</span>
            <TicketStatusPill status={ticket.status} />
          </div>

          {failure ? (
            <div role="alert" className={errorBanner}>
              {failure}
            </div>
          ) : changes === null ? (
            <p className="flex items-center gap-2 text-sm text-slate-500">
              <Loader2 className="h-4 w-4 animate-spin" /> Loading the history…
            </p>
          ) : changes.length === 0 ? (
            <p className="rounded-xl border border-dashed border-slate-300 bg-slate-50 px-4 py-6 text-center text-sm text-slate-500">
              Nobody has changed this ticket's status since it was issued.
            </p>
          ) : (
            <ol className="relative flex flex-col gap-3 border-l border-black/10 pl-4">
              {changes.map((change) => {
                const who = actorLabel(change.byUser, change.byVerifier, actors);
                return (
                  <li key={change.id} className="relative rounded-xl border border-black/5 bg-white px-4 py-3">
                    <span className="absolute -left-[1.4rem] top-4 h-2.5 w-2.5 rounded-full bg-ieee-orange ring-4 ring-[#faf8f3]" aria-hidden="true" />
                    <div className="flex flex-wrap items-center gap-1.5">
                      <TicketStatusPill status={change.fromStatus} />
                      <ArrowRight className="h-3.5 w-3.5 text-slate-400" aria-hidden="true" />
                      <span className="sr-only">to</span>
                      <TicketStatusPill status={change.toStatus} />
                    </div>
                    <p className="mt-1.5 text-xs text-slate-500">
                      {formatWhen(change.changedAt)}
                      {who ? ` · by ${who}` : ''}
                      {change.byVerifier ? ' at the gate' : ''}
                    </p>
                  </li>
                );
              })}
            </ol>
          )}

          <p className="text-xs text-slate-400">
            Ticket {ticket.responseId ? 'issued' : 'added by hand'} {formatWhen(ticket.createdAt)}.
            {changes && changes.length === 50 ? ' Only the latest 50 changes are shown.' : ''}
          </p>
        </div>
      )}
    </AdminEditDrawer>
  );
}
