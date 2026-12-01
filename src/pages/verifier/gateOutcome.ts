import type { GateCheckInResult, GateTicket, TicketStatus } from '@/types';
import type { GateSignal } from './gateFeedback';

/**
 * What the gate shows after a code is checked.
 *
 * The first six are the database's own answers from verifier_check_in(). 'undone' and 'absent'
 * are corrections the guard made on this phone afterwards, and 'error' means the question never
 * got an answer -- no signal, usually -- which must never look like a verdict on the ticket.
 */
export type GateVerdict =
  | 'admitted'
  | 'already_present'
  | 'cancelled'
  | 'wrong_event'
  | 'not_allowed'
  | 'not_found'
  | 'undone'
  | 'absent'
  | 'error';

/** The statuses the gate may set; cancelling a ticket is a portal decision. */
export type GateSettableStatus = Exclude<TicketStatus, 'cancelled'>;

export interface GateOutcome {
  /** Shared with this scan's line in the recent list, so a correction updates both. */
  id: number;
  code: string;
  verdict: GateVerdict;
  ticket: GateTicket | null;
  /** not_allowed: the event the ticket belongs to -- the only thing the gate is told about it. */
  otherEventTitle: string | null;
  /** error: why there is no answer. */
  message: string | null;
  /** A typed code puts the cursor back in the box afterwards, ready for the next one. */
  source: 'scan' | 'typed';
}

export interface RecentScan {
  id: number;
  code: string;
  verdict: GateVerdict;
  name: string | null;
  at: number;
}

export function outcomeFromAnswer(
  id: number,
  code: string,
  source: GateOutcome['source'],
  answer: GateCheckInResult
): GateOutcome {
  const base = { id, code, source, ticket: null, otherEventTitle: null, message: null };
  switch (answer.result) {
    case 'not_found':
      return { ...base, verdict: 'not_found' };
    case 'not_allowed':
      return { ...base, verdict: 'not_allowed', otherEventTitle: answer.formTitle || null };
    default:
      return { ...base, verdict: answer.result, ticket: answer.ticket };
  }
}

/** The verdict a correction leaves behind, for the card and the recent list. */
export function verdictForStatus(status: GateSettableStatus): GateVerdict {
  if (status === 'present') return 'admitted';
  return status === 'pending' ? 'undone' : 'absent';
}

/** Corrections are offered only for a ticket of this event that is not cancelled. */
export function canCorrect(outcome: GateOutcome): boolean {
  return (
    outcome.ticket !== null &&
    (outcome.verdict === 'admitted' ||
      outcome.verdict === 'already_present' ||
      outcome.verdict === 'undone' ||
      outcome.verdict === 'absent')
  );
}

export const VERDICT_LABEL: Record<GateVerdict, string> = {
  admitted: 'Admitted',
  already_present: 'Already checked in',
  cancelled: 'Cancelled ticket',
  wrong_event: 'Wrong event',
  not_allowed: 'Not allowed',
  not_found: 'Not a valid ticket',
  undone: 'Check-in undone',
  absent: 'Marked absent',
  error: 'Not checked',
};

export type GateTone = 'success' | 'warning' | 'danger' | 'neutral';

export const VERDICT_TONE: Record<GateVerdict, GateTone> = {
  admitted: 'success',
  already_present: 'warning',
  cancelled: 'danger',
  wrong_event: 'danger',
  not_allowed: 'danger',
  not_found: 'danger',
  undone: 'neutral',
  absent: 'neutral',
  error: 'neutral',
};

export const VERDICT_SIGNAL: Record<GateVerdict, GateSignal> = {
  admitted: 'success',
  already_present: 'warning',
  cancelled: 'failure',
  wrong_event: 'failure',
  not_allowed: 'failure',
  not_found: 'failure',
  undone: 'tick',
  absent: 'tick',
  error: 'failure',
};

/** "6:42 PM", with the day in front when it was not today. */
export function clockTime(value: string | number): string {
  const when = new Date(value);
  if (Number.isNaN(when.getTime())) return '';
  const time = when.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
  if (when.toDateString() === new Date().toDateString()) return time;
  return `${when.toLocaleDateString(undefined, { day: 'numeric', month: 'short' })}, ${time}`;
}

/** "6:42:15 PM": the recent list is a log, and two scans a few seconds apart need telling apart. */
export function scanTime(at: number): string {
  return new Date(at).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit', second: '2-digit' });
}

/** "just now", "8 min ago", "2 h 5 min ago". */
export function howLongAgo(value: string): string {
  const then = new Date(value).getTime();
  if (Number.isNaN(then)) return '';
  const minutes = Math.max(0, Math.floor((Date.now() - then) / 60_000));
  if (minutes < 1) return 'just now';
  if (minutes < 60) return `${minutes} min ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return minutes % 60 === 0 ? `${hours} h ago` : `${hours} h ${minutes % 60} min ago`;
  const days = Math.floor(hours / 24);
  return days === 1 ? 'yesterday' : `${days} days ago`;
}

export function messageOf(cause: unknown): string {
  return cause instanceof Error && cause.message ? cause.message : 'Something went wrong. Please try again.';
}
