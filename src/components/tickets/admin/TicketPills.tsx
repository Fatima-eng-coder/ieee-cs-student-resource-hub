import { Ban, CircleDashed, UserCheck, UserX } from 'lucide-react';
import { TICKET_STATUS_LABEL } from '@/services/ticketsService';
import type { MailLogEntry, TicketStatus } from '@/types';
import { MAIL_STATE_LABEL, formatWhen, mailKindLabel, mailStateOf, type MailState } from './ticketAdmin';

const STATUS_TONE: Record<TicketStatus, string> = {
  pending: 'bg-slate-100 text-slate-600',
  present: 'bg-emerald-50 text-emerald-700 ring-1 ring-inset ring-emerald-200',
  absent: 'bg-rose-50 text-rose-700 ring-1 ring-inset ring-rose-200',
  cancelled: 'border border-dashed border-slate-300 bg-white text-slate-400',
};

const STATUS_ICON = {
  pending: CircleDashed,
  present: UserCheck,
  absent: UserX,
  cancelled: Ban,
} satisfies Record<TicketStatus, unknown>;

/** A ticket's status. The icon is there so the four can be told apart without relying on colour. */
export function TicketStatusPill({ status }: { status: TicketStatus }) {
  const StatusIcon = STATUS_ICON[status];
  return (
    <span
      className={`inline-flex items-center gap-1 whitespace-nowrap rounded-full px-2.5 py-0.5 text-xs font-semibold ${STATUS_TONE[status]}`}
    >
      <StatusIcon className="h-3.5 w-3.5" aria-hidden="true" />
      {TICKET_STATUS_LABEL[status]}
    </span>
  );
}

const MAIL_TONE: Record<MailState, string> = {
  sent: 'bg-emerald-50 text-emerald-700',
  copied: 'bg-sky-50 text-sky-700',
  failed: 'bg-rose-50 text-rose-700',
  queued: 'bg-amber-50 text-amber-700',
  skipped: 'bg-slate-100 text-slate-500',
};

/**
 * The latest email for a ticket: Sent, Copied (an admin sent it from their own inbox), Failed,
 * Queued or Skipped, with which message it was and when. A failure or skip carries its reason,
 * shown on hover and read out by screen readers, because "Failed" alone gives nobody anything to
 * fix.
 */
export function MailStatePill({ entry }: { entry: MailLogEntry | undefined }) {
  if (!entry) return <span className="text-xs text-slate-400">Not emailed</span>;

  const state = mailStateOf(entry);
  const when = formatWhen(entry.sentAt ?? entry.createdAt);
  return (
    <span className="inline-flex flex-col items-start gap-0.5" title={entry.error ?? undefined}>
      <span className={`whitespace-nowrap rounded-full px-2 py-0.5 text-[11px] font-semibold ${MAIL_TONE[state]}`}>
        {MAIL_STATE_LABEL[state]}
      </span>
      <span className="whitespace-nowrap text-[11px] text-slate-400">
        {mailKindLabel(entry)}
        {when && ` · ${when}`}
      </span>
      {entry.error && <span className="sr-only">{entry.error}</span>}
    </span>
  );
}
