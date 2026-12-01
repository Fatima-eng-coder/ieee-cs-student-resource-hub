import { formatTicketCode, ticketUrl } from '@/config/site';
import { mailDate, type MailContext } from '@/services/mailService';
import type { MailLogEntry, MailLogStatus, MailSettings, MailTemplate, MailTemplateKind } from '@/types';

/**
 * Shared pieces of the Email page: button styles, the words used for kinds and statuses, and the
 * sample person every preview is rendered for. Kept in one place so the template list, the editor
 * and the outbox never describe the same thing two different ways.
 */

const focusRing =
  'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ieee-orange focus-visible:ring-offset-2';

export const primaryButton = `inline-flex items-center justify-center gap-2 whitespace-nowrap rounded-xl bg-ieee-orange px-4 py-2.5 text-sm font-semibold text-white shadow-sm transition hover:bg-ieee-orange-dark disabled:cursor-not-allowed disabled:opacity-60 ${focusRing}`;

export const secondaryButton = `inline-flex items-center justify-center gap-2 whitespace-nowrap rounded-xl border border-black/10 bg-white px-4 py-2.5 text-sm font-semibold text-slate-700 transition hover:border-ieee-orange/40 hover:text-ieee-orange disabled:cursor-not-allowed disabled:opacity-60 disabled:hover:border-black/10 disabled:hover:text-slate-700 ${focusRing}`;

export const dangerButton = `inline-flex items-center justify-center gap-2 whitespace-nowrap rounded-xl border border-black/10 bg-white px-4 py-2.5 text-sm font-semibold text-slate-600 transition hover:border-rose-300 hover:text-rose-600 disabled:cursor-not-allowed disabled:opacity-60 ${focusRing}`;

export const quietButton = `inline-flex items-center gap-1.5 rounded-lg border border-black/5 bg-white px-2.5 py-1.5 text-xs font-semibold text-slate-600 transition hover:border-ieee-orange/40 hover:text-ieee-orange disabled:cursor-not-allowed disabled:opacity-50 ${focusRing}`;

export const cardClass = 'rounded-2xl border border-black/5 bg-white shadow-[0_8px_30px_rgba(10,10,12,0.06)]';

/**
 * The same look as AdminInput, for the two fields the editor needs a ref to (the subject and the
 * message, so a placeholder can be dropped in at the cursor). AdminInput does not pass a ref on.
 */
export const fieldClass =
  'w-full rounded-xl border border-black/10 bg-white px-3.5 py-2.5 text-sm text-slate-800 outline-none transition focus:border-ieee-orange focus:ring-2 focus:ring-ieee-orange/20 placeholder:text-slate-400';

export const KIND_LABEL: Record<MailTemplateKind, string> = {
  confirmation: 'Confirmation',
  ticket: 'Ticket',
  general: 'General',
};

export const KIND_HELP: Record<MailTemplateKind, string> = {
  confirmation: 'Sent on its own the moment someone submits a form that has confirmation emails turned on.',
  ticket: 'Sent from the Tickets page when you email people their tickets.',
  general: 'Anything else you write to the people who registered, such as a reminder or a change of plan.',
};

export const KIND_TONE: Record<MailTemplateKind, string> = {
  confirmation: 'border-sky-200 bg-sky-50 text-sky-800',
  ticket: 'border-ieee-orange/30 bg-ieee-orange/10 text-ieee-orange-dark',
  general: 'border-slate-200 bg-slate-50 text-slate-600',
};

export const LOG_KIND_LABEL: Record<MailLogEntry['kind'], string> = {
  confirmation: 'Confirmation',
  ticket: 'Ticket',
  general: 'General',
  test: 'Test',
};

/** Queue order: what still needs somebody comes first in the filter row. */
export const LOG_STATUSES: MailLogStatus[] = ['queued', 'failed', 'sending', 'sent', 'copied', 'skipped'];

export const LOG_STATUS_LABEL: Record<MailLogStatus, string> = {
  queued: 'Queued',
  sending: 'Sending',
  sent: 'Sent',
  failed: 'Failed',
  copied: 'Copied by hand',
  skipped: 'Skipped',
};

export const LOG_STATUS_TONE: Record<MailLogStatus, string> = {
  queued: 'border-amber-300 bg-amber-100 text-amber-800',
  sending: 'border-sky-300 bg-sky-100 text-sky-800',
  sent: 'border-emerald-300 bg-emerald-100 text-emerald-800',
  failed: 'border-rose-300 bg-rose-100 text-rose-800',
  copied: 'border-indigo-300 bg-indigo-100 text-indigo-800',
  skipped: 'border-slate-300 bg-slate-100 text-slate-600',
};

export const PROVIDER_LABEL: Record<'brevo' | 'resend', string> = {
  brevo: 'Brevo',
  resend: 'Resend',
};

/** What the page shows while the real settings are still loading, or could not be read. */
export const FALLBACK_SETTINGS: MailSettings = {
  senderName: 'IEEE CS CUI',
  replyTo: '',
  logoUrl: '',
  accentColor: '#ff6c0c',
  footerText: '',
  updatedAt: '',
};

export function formatDateTime(iso: string | null | undefined): string {
  if (!iso) return '—';
  const value = new Date(iso);
  if (Number.isNaN(value.getTime())) return '—';
  return value.toLocaleString('en-US', { dateStyle: 'medium', timeStyle: 'short' });
}

/** The same rule as the database's reply_to check, so the form refuses what the server would. */
export function isEmailAddress(value: string): boolean {
  return /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(value.trim());
}

export function isHexColour(value: string): boolean {
  return /^#[0-9a-f]{6}$/i.test(value.trim());
}

export const byName = (a: MailTemplate, b: MailTemplate) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base' });

/**
 * The person every preview is addressed to. A real-looking name rather than "{{name}}" left in
 * place, because what a committee member needs to judge is how the finished email reads -- does
 * "Hi Ayesha," sit right, does the ticket box fit -- not where the placeholders are.
 */
export const SAMPLE_TICKET_CODE = 'ABCD2345EFGH';

export function sampleMailContext(qrUrl: string | null, template: { subject: string; body: string }): MailContext {
  // Answers are looked up by question, and the sample person answered nothing; each one the
  // template asks for is filled with a stand-in that says what will go there.
  const answers: Record<string, string> = {};
  for (const match of `${template.subject}\n${template.body}`.matchAll(/\{\{\s*answer:([^}]+)\}\}/gi)) {
    const label = match[1].trim();
    if (label) answers[label] = `(their answer to "${label}")`;
  }
  return {
    name: 'Ayesha Khan',
    email: 'ayesha.khan@example.com',
    formTitle: 'Sample Event',
    ticketCode: formatTicketCode(SAMPLE_TICKET_CODE),
    ticketLink: ticketUrl(SAMPLE_TICKET_CODE),
    ticketQrUrl: qrUrl,
    answers,
    date: mailDate(),
  };
}

const KNOWN_KEYS = new Set([
  'name',
  'first_name',
  'email',
  'event',
  'form_title',
  'society',
  'date',
  'ticket_code',
  'ticket_link',
  'answer',
  'ticket_qr',
  'logo',
]);
const BLOCK_KEYS = new Set(['ticket_qr', 'logo']);

/**
 * Mistakes the renderer forgives silently, said out loud while there is still time to fix them.
 *
 * A misspelt placeholder is not an error to the renderer -- it is sent exactly as typed, braces
 * and all -- and {{ticket_qr}} in the middle of a sentence is left as text because the QR is a
 * whole block. Both look fine to the person writing and wrong to everyone who receives it.
 */
export function templateWarnings(template: { subject: string; body: string }): string[] {
  const warnings: string[] = [];
  const seen = new Set<string>();
  const check = (text: string, where: 'subject' | 'body') => {
    for (const match of text.matchAll(/\{\{([^}]*)\}\}/g)) {
      const inner = match[1].trim();
      const key = inner.split(':')[0].trim().toLowerCase();
      const token = match[0];
      if (!KNOWN_KEYS.has(key)) {
        const message = `${token} is not a placeholder the site knows, so it will be sent exactly as typed. Check the spelling, or pick one from the list.`;
        if (!seen.has(message)) warnings.push(message);
        seen.add(message);
      } else if (key === 'answer' && !inner.includes(':')) {
        const message = 'An answer placeholder needs the question after a colon, like {{answer:Roll number}}.';
        if (!seen.has(message)) warnings.push(message);
        seen.add(message);
      } else if (BLOCK_KEYS.has(key)) {
        // The renderer's own test for a block line, so this never disagrees with what is sent.
        const alone = new RegExp(`^\\{\\{\\s*${key}\\s*\\}\\}$`, 'i');
        const ownLine = where === 'body' && text.split(/\r?\n/).some((line) => alone.test(line.trim()));
        if (!ownLine) {
          const message =
            where === 'subject'
              ? `${token} cannot go in the subject; it is a picture. Put it in the message, on a line of its own.`
              : `${token} only works on a line of its own. As it is, it will be sent as plain text.`;
          if (!seen.has(message)) warnings.push(message);
          seen.add(message);
        }
      }
    }
  };
  check(template.subject, 'subject');
  check(template.body, 'body');
  return warnings;
}
