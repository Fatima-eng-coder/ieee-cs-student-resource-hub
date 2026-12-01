import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { AtSign, Loader2, MailWarning, RefreshCw, Send } from 'lucide-react';
import AdminEditDrawer from '@/components/admin/AdminEditDrawer';
import { AdminField, AdminSelect } from '@/components/admin/AdminField';
import { mailService, type SendResult } from '@/services/mailService';
import type { MailConnection, MailLogEntry, MailTemplate, Ticket } from '@/types';
import { copyText } from '@/utils/qr';
import { actionBtn, errorBanner, pickTemplateId, plural, primaryBtn, secondaryBtn, successBanner } from './ticketAdmin';

/**
 * Sends the selected people their tickets through the site's email service.
 *
 * Asks the service whether it can send before offering to, because a committee member finding
 * out after pressing Send that nothing is connected has lost the time they had. When it cannot,
 * this says so plainly and points at the way that always works: the Share drawer, which copies
 * each person's message and QR for sending from one's own inbox.
 *
 * The send goes in batches. One request for three hundred tickets is one long wait with no word
 * of progress and, if the connection drops halfway, no way of knowing who got theirs; batches
 * show how far it has got and stop at a failure with the count of what already went.
 */

const BATCH = 20;

interface EmailTicketsProps {
  tickets: Ticket[];
  templates: MailTemplate[];
  preferredTemplateId: string | null | undefined;
  latestMail: Map<string, MailLogEntry>;
  /** `ok` is false when anything failed or sending stopped early. */
  onSent: (summary: string, ok: boolean) => void;
  onConnection: (connection: MailConnection) => void;
  /** True while a send run is going, so the page can keep the drawer open until it ends. */
  onBusyChange: (busy: boolean) => void;
}

interface Outcome {
  sent: number;
  skipped: { name: string; reason: string }[];
  failed: { name: string; reason: string }[];
  /** Set when a batch could not be sent at all; the counts above are what went before it. */
  stopped: string | null;
}

function EmailTicketsContent({
  tickets,
  templates,
  preferredTemplateId,
  latestMail,
  onSent,
  onConnection,
  onBusyChange,
}: EmailTicketsProps) {
  const [connection, setConnection] = useState<MailConnection | null>(null);
  const [checks, setChecks] = useState(0);
  const [templateId, setTemplateId] = useState(() => pickTemplateId(templates, preferredTemplateId) ?? '');
  const [progress, setProgress] = useState<{ done: number; total: number } | null>(null);
  const [outcome, setOutcome] = useState<Outcome | null>(null);
  // Answered here rather than in the page's banner, which sits behind this drawer's backdrop.
  const [copyNote, setCopyNote] = useState<{ ok: boolean; text: string } | null>(null);

  useEffect(() => {
    let alive = true;
    void mailService.connection().then((result) => {
      if (!alive) return;
      setConnection(result);
      onConnection(result);
    });
    return () => {
      alive = false;
    };
    // onConnection only reports back; asking again is what `checks` is for.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [checks]);

  const cancelled = tickets.filter((ticket) => ticket.status === 'cancelled');
  const withoutEmail = tickets.filter((ticket) => ticket.status !== 'cancelled' && !ticket.attendeeEmail.trim());
  const eligible = tickets.filter((ticket) => ticket.status !== 'cancelled' && ticket.attendeeEmail.trim());
  const alreadyHandled = eligible.filter((ticket) => {
    const status = latestMail.get(ticket.id)?.status;
    return status === 'sent' || status === 'copied';
  });
  const template = templates.find((item) => item.id === templateId) ?? null;
  const sending = progress !== null && outcome === null;

  const copyAddresses = async () => {
    const emails = [...new Set(tickets.map((ticket) => ticket.attendeeEmail.trim()).filter(Boolean))];
    if (emails.length === 0) {
      setCopyNote({ ok: false, text: 'None of the selected people have an email address.' });
      return;
    }
    setCopyNote(
      (await copyText(emails.join(', ')))
        ? {
            ok: true,
            text: `${plural(emails.length, 'address', 'addresses')} copied. Paste them into Bcc, so nobody sees everyone else's address.`,
          }
        : { ok: false, text: 'Your browser did not allow copying. Please try again.' }
    );
  };

  const copyNoteView = (
    <div aria-live="polite">{copyNote && <div className={copyNote.ok ? successBanner : errorBanner}>{copyNote.text}</div>}</div>
  );

  const send = async () => {
    if (!template || eligible.length === 0) return;
    const names = new Map(tickets.map((ticket) => [ticket.id, ticket.attendeeName || ticket.attendeeEmail]));
    const result: Outcome = { sent: 0, skipped: [], failed: [], stopped: null };
    const describe = (item: SendResult, fallback: string) => ({ name: names.get(item.ticketId) ?? 'Someone', reason: item.error || fallback });

    setOutcome(null);
    setProgress({ done: 0, total: eligible.length });
    // The page keeps the drawer open until this ends. The loop cannot throw: each batch's
    // failure is caught and ends the run, so the flag always comes back down.
    onBusyChange(true);

    for (let start = 0; start < eligible.length; start += BATCH) {
      const batch = eligible.slice(start, start + BATCH);
      try {
        const results = await mailService.sendTickets(
          batch.map((ticket) => ticket.id),
          template.id
        );
        for (const item of results) {
          if (item.status === 'sent') result.sent += 1;
          else if (item.status === 'skipped') result.skipped.push(describe(item, 'Nothing to send.'));
          else result.failed.push(describe(item, 'The provider refused it.'));
        }
      } catch (err) {
        result.stopped = err instanceof Error ? err.message : 'The email service stopped responding.';
        break;
      }
      setProgress({ done: Math.min(start + batch.length, eligible.length), total: eligible.length });
    }

    onBusyChange(false);

    setOutcome(result);
    const parts = [`${plural(result.sent, 'ticket')} emailed`];
    if (result.failed.length) parts.push(`${result.failed.length} failed`);
    if (result.skipped.length) parts.push(`${result.skipped.length} skipped`);
    onSent(
      `${parts.join(', ')}.${result.stopped ? ' Sending stopped part-way, so the rest were not sent.' : ''}`,
      !result.stopped && result.failed.length === 0
    );
  };

  if (connection === null) {
    return (
      <p className="flex items-center gap-2 text-sm text-slate-500" aria-live="polite">
        <Loader2 className="h-4 w-4 animate-spin" /> Checking whether site email is connected…
      </p>
    );
  }

  if (!connection.configured) {
    return (
      <div className="flex flex-col gap-4">
        <div className="rounded-2xl border border-amber-200 bg-amber-50 p-4 text-sm text-amber-900">
          <p className="flex items-center gap-2 font-display font-bold">
            <MailWarning className="h-4 w-4" aria-hidden="true" /> Site email is not connected yet
          </p>
          <p className="mt-2">
            {connection.reachable
              ? 'The email service is in place, but no email provider is connected to it, so nothing can be sent from here.'
              : 'The site cannot send email yet because the email service has not been set up.'}
          </p>
          <p className="mt-2">You can still get every ticket out today from your own inbox:</p>
          <ul className="mt-1 list-disc space-y-1 pl-5">
            <li>
              Press <span className="font-semibold">Send</span> on a ticket to copy its message and QR, or open it straight in
              Gmail.
            </li>
            <li>Each copy is marked “Copied” in the table, so the team can see who has been looked after.</li>
          </ul>
        </div>
        <div className="flex flex-wrap gap-2">
          <button type="button" className={secondaryBtn} onClick={() => void copyAddresses()}>
            <AtSign className="h-4 w-4" /> Copy their email addresses
          </button>
          <Link to="/portal/mail" className={secondaryBtn}>
            Set up email
          </Link>
          <button
            type="button"
            className={secondaryBtn}
            onClick={() => {
              setConnection(null);
              setChecks((count) => count + 1);
            }}
          >
            <RefreshCw className="h-4 w-4" /> Check again
          </button>
        </div>
        {copyNoteView}
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-4">
      <p className="text-sm text-slate-600">
        Sending from <span className="font-semibold text-slate-800">{connection.from || 'the site address'}</span>
        {connection.provider ? ` through ${connection.provider === 'brevo' ? 'Brevo' : 'Resend'}` : ''}.
      </p>

      {templates.length === 0 ? (
        <div className={errorBanner}>
          There are no email templates yet. Write a ticket message on the{' '}
          <Link to="/portal/mail" className="font-semibold underline">
            Email page
          </Link>{' '}
          first.
        </div>
      ) : (
        <AdminField label="Message" hint="The form's ticket template is chosen for you when it has one.">
          <AdminSelect value={templateId} onChange={(e) => setTemplateId(e.target.value)} disabled={sending}>
            {templates.map((item) => (
              <option key={item.id} value={item.id}>
                {item.name}
                {item.kind === 'ticket' ? '' : ` (${item.kind} template)`}
              </option>
            ))}
          </AdminSelect>
        </AdminField>
      )}

      <div className="rounded-xl border border-black/5 bg-white px-4 py-3 text-sm text-slate-600">
        <p>
          <span className="font-display text-lg font-bold text-slate-900">{eligible.length}</span>{' '}
          {eligible.length === 1 ? 'person' : 'people'} will be emailed their own ticket and QR.
        </p>
        {(cancelled.length > 0 || withoutEmail.length > 0) && (
          <p className="mt-1 text-xs text-slate-500">
            Left out:{' '}
            {[
              cancelled.length ? `${plural(cancelled.length, 'cancelled ticket')}` : '',
              withoutEmail.length ? `${withoutEmail.length} with no email address` : '',
            ]
              .filter(Boolean)
              .join(' and ')}
            .
          </p>
        )}
        {alreadyHandled.length > 0 && (
          <p className="mt-1 text-xs text-amber-700">
            {alreadyHandled.length === eligible.length ? 'All of them' : `${alreadyHandled.length} of them`} already had their ticket
            sent or copied, and will get it again.
          </p>
        )}
      </div>

      <div aria-live="polite" className="flex flex-col gap-3">
        {progress && !outcome && (
          <div>
            <p className="flex items-center gap-2 text-sm text-slate-600">
              <Loader2 className="h-4 w-4 animate-spin" /> Sending {progress.done} of {progress.total}…
            </p>
            <div className="mt-2 h-2 overflow-hidden rounded-full bg-slate-100">
              <div
                className="h-full bg-ieee-orange transition-[width]"
                style={{ width: `${progress.total ? (progress.done / progress.total) * 100 : 0}%` }}
              />
            </div>
          </div>
        )}

        {outcome && (
          <>
            {outcome.sent > 0 && <div className={successBanner}>{plural(outcome.sent, 'ticket')} emailed.</div>}
            {outcome.stopped && (
              <div className={errorBanner}>
                Sending stopped: {outcome.stopped} The ones counted above did go; the rest did not. Try again, or send them one at a time with Send.
              </div>
            )}
            {outcome.failed.length > 0 && (
              <div className={errorBanner}>
                <p>{plural(outcome.failed.length, 'email')} could not be sent:</p>
                <ul className="mt-1 list-disc space-y-0.5 pl-5 text-xs font-normal">
                  {outcome.failed.slice(0, 12).map((item, index) => (
                    <li key={index}>
                      {item.name}: {item.reason}
                    </li>
                  ))}
                  {outcome.failed.length > 12 && <li>…and {outcome.failed.length - 12} more.</li>}
                </ul>
              </div>
            )}
            {outcome.skipped.length > 0 && (
              <div className="rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm font-medium text-amber-800">
                <p>{plural(outcome.skipped.length, 'ticket')} skipped:</p>
                <ul className="mt-1 list-disc space-y-0.5 pl-5 text-xs font-normal">
                  {outcome.skipped.slice(0, 12).map((item, index) => (
                    <li key={index}>
                      {item.name}: {item.reason}
                    </li>
                  ))}
                  {outcome.skipped.length > 12 && <li>…and {outcome.skipped.length - 12} more.</li>}
                </ul>
              </div>
            )}
          </>
        )}
      </div>

      <div className="flex flex-wrap gap-2">
        <button
          type="button"
          className={`${primaryBtn} flex-1`}
          disabled={!template || eligible.length === 0 || sending}
          onClick={() => void send()}
        >
          {sending ? <Loader2 className="h-4 w-4 animate-spin" /> : <Send className="h-4 w-4" />}
          {outcome ? 'Send again' : `Email ${plural(eligible.length, 'ticket')}`}
        </button>
        <button type="button" className={actionBtn} onClick={() => void copyAddresses()} disabled={sending}>
          <AtSign className="h-3.5 w-3.5" /> Copy addresses
        </button>
      </div>
      {copyNoteView}
    </div>
  );
}

/** "Email tickets" for the selected rows, or for everyone still waiting for theirs. */
export default function EmailTicketsDrawer({
  open,
  onClose,
  subtitle,
  ...rest
}: EmailTicketsProps & { open: boolean; onClose: () => void; subtitle?: string }) {
  return (
    <AdminEditDrawer
      open={open}
      title="Email tickets"
      subtitle={subtitle ?? `${plural(rest.tickets.length, 'person', 'people')} selected`}
      onClose={onClose}
    >
      {open && <EmailTicketsContent {...rest} />}
    </AdminEditDrawer>
  );
}
