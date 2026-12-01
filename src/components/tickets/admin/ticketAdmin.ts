import { formatTicketCode, normalizeTicketCode, ticketUrl } from '@/config/site';
import { TICKET_STATUS_LABEL } from '@/services/ticketsService';
import type { CsvColumn } from '@/utils/csv';
import type { MailLogEntry, MailSettings, MailTemplate, Ticket, TicketStatus } from '@/types';

/**
 * Shared vocabulary of the ticket desk (/portal/tickets).
 *
 * The table, the phone cards, the drawers and the CSV all describe the same few things -- who
 * changed a status and when, whether a ticket was mailed, what a search matches. They live here
 * so the five places cannot drift apart: a desk where the card says "by Main gate" and the export
 * says nothing is a desk nobody trusts when two people disagree about who let someone in.
 */

const focusRing = 'focus:outline-none focus-visible:ring-2 focus-visible:ring-ieee-orange/60';

const outlineBtn = `inline-flex items-center justify-center gap-1.5 whitespace-nowrap rounded-lg border border-black/5 bg-white font-semibold text-slate-600 transition hover:border-ieee-orange/40 hover:text-ieee-orange disabled:cursor-not-allowed disabled:opacity-50 ${focusRing}`;

/** The small outlined button used in rows across the portal. */
export const actionBtn = `${outlineBtn} px-2.5 py-1.5 text-xs`;

/** The same, a size up, for the share drawer's tool buttons and other thumb-sized targets. */
export const toolBtn = `${outlineBtn} min-h-10 px-3 py-2 text-sm`;

export const primaryBtn = `inline-flex items-center justify-center gap-2 rounded-xl bg-ieee-orange px-4 py-2.5 text-sm font-semibold text-white shadow-sm transition hover:bg-ieee-orange-dark disabled:cursor-not-allowed disabled:opacity-60 ${focusRing} focus-visible:ring-offset-2`;

export const secondaryBtn = `inline-flex items-center justify-center gap-2 rounded-xl border border-black/10 bg-white px-4 py-2.5 text-sm font-semibold text-slate-700 transition hover:border-ieee-orange/40 hover:text-ieee-orange disabled:cursor-not-allowed disabled:opacity-60 ${focusRing}`;

export const errorBanner = 'rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-sm font-medium text-rose-700';
export const successBanner = 'rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm font-medium text-emerald-700';

/** Display names by id, as ticketsService.actorNames() returns them. */
export interface ActorNames {
  verifiers: Map<string, string>;
  users: Map<string, string>;
}

export const NO_ACTORS: ActorNames = { verifiers: new Map(), users: new Map() };

/**
 * Who made a change. An id that is no longer in the lists still says what KIND of person it was:
 * a gate account created after the page loaded, or a team member whose profile this admin cannot
 * read, is still a gate or a person, not a blank.
 */
export function actorLabel(byUser: string | null, byVerifier: string | null, actors: ActorNames): string | null {
  if (byVerifier) return actors.verifiers.get(byVerifier) ?? 'a gate account';
  if (byUser) return actors.users.get(byUser) ?? 'a team member';
  return null;
}

/** "10:42 AM" today, "Dec 3, 10:42 AM" this year, the year as well before that. */
export function formatWhen(iso: string | null | undefined): string {
  if (!iso) return '';
  const when = new Date(iso);
  if (Number.isNaN(when.getTime())) return '';
  const now = new Date();
  const time = when.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' });
  if (when.toDateString() === now.toDateString()) return time;
  const date = when.toLocaleDateString('en-US', {
    month: 'short',
    day: 'numeric',
    ...(when.getFullYear() === now.getFullYear() ? {} : { year: 'numeric' as const }),
  });
  return `${date}, ${time}`;
}

/**
 * When the status last changed and who changed it -- "10:42 AM · by Main gate" -- or null for a
 * ticket nobody has touched since it was issued.
 */
export function lastChangeText(ticket: Ticket, actors: ActorNames): string | null {
  if (!ticket.statusChangedAt) return null;
  const who = actorLabel(ticket.statusChangedByUser, ticket.statusChangedByVerifier, actors);
  return [formatWhen(ticket.statusChangedAt), who ? `by ${who}` : ''].filter(Boolean).join(' · ');
}

/** What the mail column says. 'sending' is folded into 'queued': to the desk both mean "not yet". */
export type MailState = 'sent' | 'copied' | 'failed' | 'queued' | 'skipped';

export function mailStateOf(entry: MailLogEntry): MailState {
  const status = entry.status;
  return status === 'sending' ? 'queued' : status;
}

export const MAIL_STATE_LABEL: Record<MailState, string> = {
  sent: 'Sent',
  copied: 'Copied',
  failed: 'Failed',
  queued: 'Queued',
  skipped: 'Skipped',
};

export function mailKindLabel(entry: MailLogEntry): string {
  if (entry.kind === 'confirmation') return 'Confirmation';
  if (entry.kind === 'ticket') return 'Ticket';
  return 'Email';
}

/**
 * The newest mail entry for each ticket. The log arrives newest first, so the first entry seen
 * for a ticket is the one that counts. Test sends are left out: they go to a committee member's
 * own address, never to the person holding the ticket.
 */
export function latestMailByTicket(log: MailLogEntry[]): Map<string, MailLogEntry> {
  const latest = new Map<string, MailLogEntry>();
  for (const entry of log) {
    if (!entry.ticketId || entry.kind === 'test' || latest.has(entry.ticketId)) continue;
    latest.set(entry.ticketId, entry);
  }
  return latest;
}

/**
 * The tickets that have been sent to their holder, or are on their way: a ticket email sent, or
 * copied out to send by hand, and a confirmation that carried the ticket (on a form that hands
 * tickets over as people register; a form that sends them later queues confirmations without one).
 *
 * Every entry counts, not just the newest: a ticket that went out on Monday and then failed on a
 * resend on Tuesday has still reached its holder. One queued or being sent counts as well, so the
 * same person is not sent theirs twice while the first is still going out. Test sends never count.
 */
export function ticketsSentOut(log: MailLogEntry[]): Set<string> {
  const sent = new Set<string>();
  for (const entry of log) {
    if (!entry.ticketId || entry.kind === 'test') continue;
    if (entry.status === 'sent' || entry.status === 'copied' || entry.status === 'queued' || entry.status === 'sending') {
      sent.add(entry.ticketId);
    }
  }
  return sent;
}

/**
 * Whether a ticket matches what was typed in the search box: part of the name or email, or part
 * of the code however it was typed -- with or without dashes, in lower case, or with an O for a
 * zero, exactly as the gate reads codes. The code is only tried from four characters on, so a
 * short name such as "Ali" (read as A11) does not also pull in every code that happens to hold it.
 */
export function ticketMatches(ticket: Ticket, query: string): boolean {
  const q = query.trim().toLowerCase();
  if (!q) return true;
  if (ticket.attendeeName.toLowerCase().includes(q) || ticket.attendeeEmail.toLowerCase().includes(q)) return true;
  const code = normalizeTicketCode(q);
  return code.length >= 4 && ticket.code.includes(code);
}

/** The template an email or a copied message starts from: the form's own choice when it still exists. */
export function pickTemplateId(templates: MailTemplate[], preferred: string | null | undefined): string | null {
  if (preferred && templates.some((template) => template.id === preferred)) return preferred;
  return templates.find((template) => template.kind === 'ticket')?.id ?? templates[0]?.id ?? null;
}

/**
 * What the messages look like when the society's settings could not be read. The copy flow has to
 * work with nothing set up at all -- that is the whole reason it exists -- so it falls back to
 * the same defaults mailService uses for a missing settings row.
 */
export const FALLBACK_MAIL_SETTINGS: MailSettings = {
  senderName: 'IEEE CS CUI',
  replyTo: '',
  logoUrl: '',
  accentColor: '#ff6c0c',
  footerText: '',
  updatedAt: '',
};

export function looksLikeEmail(value: string): boolean {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value.trim());
}

/** Excel reads YYYY-MM-DD HH:MM as a timestamp; the on-screen format as text. */
function csvDateTime(iso: string | null): string {
  if (!iso) return '';
  const value = new Date(iso);
  if (Number.isNaN(value.getTime())) return '';
  const pad = (part: number) => String(part).padStart(2, '0');
  return `${value.getFullYear()}-${pad(value.getMonth() + 1)}-${pad(value.getDate())} ${pad(value.getHours())}:${pad(value.getMinutes())}`;
}

/**
 * The attendance sheet. The ticket link is included so the same file can drive a mail merge from
 * a committee member's own inbox when no email provider is connected.
 */
export function ticketCsvColumns(actors: ActorNames): CsvColumn<Ticket>[] {
  return [
    { key: 'attendeeName', header: 'Name' },
    { key: 'attendeeEmail', header: 'Email' },
    { key: 'code', header: 'Ticket code', value: (ticket) => formatTicketCode(ticket.code) },
    { key: 'status', header: 'Status', value: (ticket) => TICKET_STATUS_LABEL[ticket.status] },
    { key: 'statusChangedAt', header: 'Status time', value: (ticket) => csvDateTime(ticket.statusChangedAt) },
    {
      key: 'changedBy',
      header: 'Changed by',
      value: (ticket) => actorLabel(ticket.statusChangedByUser, ticket.statusChangedByVerifier, actors) ?? '',
    },
    { key: 'note', header: 'Note' },
    { key: 'link', header: 'Ticket link', value: (ticket) => ticketUrl(ticket.code) },
  ];
}

/** The statuses the desk sets by hand, in the order the buttons show them. */
export const QUICK_STATUSES = ['present', 'absent', 'pending'] as const satisfies readonly TicketStatus[];

export const plural = (count: number, noun: string, many = `${noun}s`) => `${count} ${count === 1 ? noun : many}`;
