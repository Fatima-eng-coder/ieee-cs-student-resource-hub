import { SITE_URL } from '@/config/site';
import type { FormDef, VerifierAccount } from '@/types';

/**
 * Wording and rules shared by the verifier pages in the portal.
 *
 * Kept out of the components so the list, the drawers and the hand-over card all describe an
 * account the same way -- a manager who reads "All events with tickets" in the table and
 * something else on the card they forward to the gate would reasonably wonder which is true.
 */

/**
 * Where the security team signs in.
 *
 * Built from SITE_URL rather than the address bar: the link is copied into a message and opened
 * on somebody else's phone, so it has to be the one address that keeps working, not whichever
 * deployment the manager happened to be signed in on.
 */
export const GATE_URL = `${SITE_URL}/verifier`;

/** The same rule as the verifier_accounts_username_check constraint. */
export const USERNAME_PATTERN = /^[a-z0-9][a-z0-9._-]{2,31}$/;
export const USERNAME_MAX = 32;

/**
 * The database refuses anything shorter (private.assert_verifier_password) -- generated passwords
 * are 12 -- and bcrypt reads no further than 72.
 */
export const PASSWORD_MIN = 10;
export const PASSWORD_MAX = 72;

/** create_verifier_account() keeps the first 80 characters and drops the rest. */
export const DISPLAY_NAME_MAX = 80;

export const USERNAME_RULE = '3 to 32 characters: lowercase letters, numbers, dots, dashes and underscores.';

/**
 * Why a username would be refused, or null when it would not.
 *
 * Checked as the manager types rather than on save. The database refuses the same usernames,
 * but only once the whole form has been sent, and it can only name the rule, not which part of
 * what was typed broke it. An empty box is not a problem here -- it is "not finished yet", and
 * the save button says so.
 */
export function usernameProblem(username: string): string | null {
  if (!username) return null;
  if (/\s/.test(username)) return 'No spaces. Use a dot, dash or underscore instead.';
  if (!/^[a-z0-9]/.test(username)) return 'Start with a letter or a number.';
  if (/[^a-z0-9._-]/.test(username)) return 'Only lowercase letters, numbers, dots, dashes and underscores.';
  if (username.length < 3) return 'At least 3 characters.';
  if (username.length > USERNAME_MAX) return `At most ${USERNAME_MAX} characters.`;
  return USERNAME_PATTERN.test(username) ? null : USERNAME_RULE;
}

/** Why a password would be refused, or null when it would not. */
export function passwordProblem(password: string): string | null {
  if (password.length < PASSWORD_MIN) {
    const short = PASSWORD_MIN - password.length;
    return `At least ${PASSWORD_MIN} characters — ${short} more to go.`;
  }
  if (password.length > PASSWORD_MAX) return `At most ${PASSWORD_MAX} characters.`;
  return null;
}

export const ALL_EVENTS_LABEL = 'All events with tickets';

/** The events choice in the drawers: every form that issues tickets, or a list. */
export type EventsScope = 'all' | 'some';

export interface EventsSummary {
  /** The account may work every form that issues tickets. */
  all: boolean;
  /** Titles of the chosen forms that still exist. */
  titles: string[];
  /** Chosen forms that have since been deleted. */
  removed: number;
  /** False while the forms list is missing, so titles cannot be known. */
  known: boolean;
  count: number;
}

/**
 * Which events an account may check people in for.
 *
 * A chosen form can be deleted after the account was set up. Its id stays in the account's list
 * (it is just a uuid array, with nothing to cascade), so it is counted separately rather than
 * shown as a blank title or quietly dropped -- the second would make a list of one deleted form
 * read as "no events", which is not the same as the "all events" the database would assume.
 */
export function summarizeEvents(formIds: string[] | null, formsById: Map<string, FormDef> | null): EventsSummary {
  if (!formIds || formIds.length === 0) {
    return { all: true, titles: [], removed: 0, known: true, count: 0 };
  }
  if (!formsById) {
    return { all: false, titles: [], removed: 0, known: false, count: formIds.length };
  }
  const titles: string[] = [];
  let removed = 0;
  for (const id of formIds) {
    const form = formsById.get(id);
    if (form) titles.push(form.title.trim() || 'Untitled form');
    else removed += 1;
  }
  return { all: false, titles, removed, known: true, count: formIds.length };
}

const plural = (count: number, one: string, many: string) => `${count} ${count === 1 ? one : many}`;

/** The summary as one line, for the copied hand-over text and for screen readers. */
export function eventsText(summary: EventsSummary): string {
  if (summary.all) return ALL_EVENTS_LABEL;
  if (!summary.known) return plural(summary.count, 'chosen event', 'chosen events');
  const parts = [...summary.titles];
  if (summary.removed > 0) parts.push(plural(summary.removed, 'deleted form', 'deleted forms'));
  return parts.length > 0 ? parts.join(', ') : 'No events';
}

export type AccountStatusKind = 'active' | 'off' | 'locked';

export interface AccountStatus {
  kind: AccountStatusKind;
  label: string;
}

/** A clock time in the reader's own zone, e.g. "2:05 PM". */
export function formatClock(iso: string): string {
  const when = new Date(iso);
  if (Number.isNaN(when.getTime())) return '';
  return when.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' });
}

/** A full date and time, for tooltips under a relative time. */
export function formatDateTime(iso: string): string {
  const when = new Date(iso);
  if (Number.isNaN(when.getTime())) return '';
  return when.toLocaleString('en-US', { dateStyle: 'medium', timeStyle: 'short' });
}

/**
 * Switched off wins over locked: a lockout on an account that cannot sign in anyway is not
 * something anyone needs to act on. A lock in the past is no lock at all -- verifier_login()
 * compares against now() and the column is only cleared on the next good sign-in -- so `now`
 * is passed in and ticks, and the badge turns back to Active without a reload.
 */
export function accountStatus(account: VerifierAccount, now: number): AccountStatus {
  if (!account.isActive) return { kind: 'off', label: 'Switched off' };
  if (account.lockedUntil) {
    const until = new Date(account.lockedUntil).getTime();
    if (!Number.isNaN(until) && until > now) {
      return { kind: 'locked', label: `Locked until ${formatClock(account.lockedUntil)}` };
    }
  }
  return { kind: 'active', label: 'Active' };
}

/** "Never", "Just now", "12 minutes ago", "Yesterday", then a date. */
export function lastSignInLabel(iso: string | null, now: number): string {
  if (!iso) return 'Never';
  const then = new Date(iso).getTime();
  if (Number.isNaN(then)) return 'Never';
  const minutes = Math.floor((now - then) / 60_000);
  if (minutes < 1) return 'Just now';
  if (minutes < 60) return plural(minutes, 'minute ago', 'minutes ago');
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return plural(hours, 'hour ago', 'hours ago');
  const days = Math.floor(hours / 24);
  if (days === 1) return 'Yesterday';
  if (days < 7) return `${days} days ago`;
  return new Date(iso).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
}

/** How an account is named on screen: the display name, or the username when it has none. */
export const accountName = (account: Pick<VerifierAccount, 'displayName' | 'username'>) =>
  account.displayName.trim() || account.username;

export interface HandoverDetails {
  displayName: string;
  username: string;
  password: string;
  events: string;
}

/**
 * Everything the person at the gate needs, as one block to paste into a direct message.
 *
 * Plain text on purpose: it lands in WhatsApp as often as in email, and formatting that one app
 * renders shows up as stray asterisks in another.
 */
export function handoverText({ displayName, username, password, events }: HandoverDetails): string {
  return [
    'IEEE CS CUI — gate verifier sign-in',
    displayName ? `For: ${displayName}` : null,
    '',
    `Open: ${GATE_URL}`,
    `Username: ${username}`,
    `Password: ${password}`,
    `Events: ${events}`,
    '',
    'Sign in on the phone you will scan tickets with, and keep these details to yourself.',
  ]
    .filter((line): line is string => line !== null)
    .join('\n');
}
