import { useEffect, useRef, useState } from 'react';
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
  /**
   * The tickets worth trying again: refused by the provider, unanswered, being emailed by another
   * send whose outcome is not known yet (the server's "busy"), or never reached because sending
   * stopped. Never the ones that went -- "send again" used to mean everyone, so a retry after one
   * failure emailed every other person a second copy -- and never the skipped ones, which the
   * server would skip again for the same reason. Before a retry each of these is checked against
   * the Outbox once more (see retry()), because "no answer" is not "not sent".
   */
  retry: Ticket[];
}

/** How many ticket ids go into one Outbox read: they travel in the URL. */
const RECHECK_CHUNK = 50;

/** For the busy state: the button stays focusable (aria-disabled) and looks disabled. */
const ariaDisabledLook = 'aria-disabled:cursor-not-allowed aria-disabled:opacity-60';

function EmailTicketsContent({
  tickets,
  templates,
  preferredTemplateId,
  latestMail,
  onSent,
  onConnection,
  onBusyChange,
  onDone,
}: EmailTicketsProps & { onDone: () => void }) {
  const [connection, setConnection] = useState<MailConnection | null>(null);
  const [checks, setChecks] = useState(0);
  const [templateId, setTemplateId] = useState(() => pickTemplateId(templates, preferredTemplateId) ?? '');
  const [progress, setProgress] = useState<{ done: number; total: number } | null>(null);
  const [outcome, setOutcome] = useState<Outcome | null>(null);
  // Answered here rather than in the page's banner, which sits behind this drawer's backdrop.
  const [copyNote, setCopyNote] = useState<{ ok: boolean; text: string } | null>(null);
  /** Reading the Outbox before a retry. */
  const [checking, setChecking] = useState(false);
  const [recheckError, setRecheckError] = useState<string | null>(null);
  /**
   * For each ticket, when its newest Outbox entry was made before this drawer first sent it (''
   * for none). A retry counts as "went after all" only an entry newer than that -- timestamps the
   * server wrote on both sides, so the browser's clock never enters into it.
   */
  const baseline = useRef(new Map<string, string>());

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
  const busy = sending || checking;
  // Fixed once a run has started, so a retry sends what the first run sent -- unless the run was
  // stopped, which is often the message's own fault (a template deleted meanwhile) and has to be
  // put right by choosing another.
  const templateLocked = busy || (progress !== null && !outcome?.stopped);
  const leftOut = [
    cancelled.length ? `${plural(cancelled.length, 'cancelled ticket')}` : '',
    withoutEmail.length ? `${withoutEmail.length} with no email address` : '',
  ]
    .filter(Boolean)
    .join(' and ');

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

  /**
   * Emails `targets`: everyone eligible the first time, only what did not go on a retry. A retry
   * carries the earlier outcome forward, so its sent count and skipped list are not lost.
   */
  const send = async (targets: Ticket[], carry?: { sent: number; skipped: Outcome['skipped'] }) => {
    if (!template || targets.length === 0) return;
    // From the tickets being sent as well as the live list: the page's filters can drop someone
    // from the list mid-run (just emailed, just checked in), and they still need a name here.
    const names = new Map([...tickets, ...targets].map((ticket) => [ticket.id, ticket.attendeeName || ticket.attendeeEmail]));
    const result: Outcome = {
      sent: carry?.sent ?? 0,
      skipped: [...(carry?.skipped ?? [])],
      failed: [],
      stopped: null,
      retry: [],
    };
    const describe = (item: SendResult, fallback: string) => ({ name: names.get(item.ticketId) ?? 'Someone', reason: item.error || fallback });
    const settled = new Set<string>();

    setRecheckError(null);
    setOutcome(null);
    setProgress({ done: 0, total: targets.length });
    // The page keeps the drawer open until this ends. Nothing below can throw past the catches,
    // so the flag always comes back down.
    onBusyChange(true);

    // Each ticket's newest Outbox entry before this drawer first sends it, so a retry can tell what
    // went since. The page's copy of the log covers most tickets; any it has no entry for (it
    // could not be read, or the ticket's history is older than the rows it keeps) is read from the
    // server, and if that fails nothing is sent -- guessing "none" here would later let an old
    // email pass for a new one.
    const unknown: string[] = [];
    for (const ticket of targets) {
      if (baseline.current.has(ticket.id)) continue;
      const known = latestMail.get(ticket.id);
      if (known) baseline.current.set(ticket.id, known.createdAt);
      else unknown.push(ticket.id);
    }
    try {
      for (let start = 0; start < unknown.length; start += RECHECK_CHUNK) {
        const ids = unknown.slice(start, start + RECHECK_CHUNK);
        // Newest first, so the first entry seen for a ticket is its newest.
        for (const entry of await mailService.listLog({ ticketIds: ids, limit: 1000 })) {
          if (entry.ticketId && entry.kind !== 'test' && !baseline.current.has(entry.ticketId)) {
            baseline.current.set(entry.ticketId, entry.createdAt);
          }
        }
        for (const id of ids) if (!baseline.current.has(id)) baseline.current.set(id, '');
      }
    } catch {
      onBusyChange(false);
      setProgress(null);
      setRecheckError('The Outbox could not be read, so nothing was sent. Please try again in a moment.');
      return;
    }

    for (let start = 0; start < targets.length; start += BATCH) {
      const batch = targets.slice(start, start + BATCH);
      try {
        const results = await mailService.sendTickets(
          batch.map((ticket) => ticket.id),
          template.id
        );
        const answered = new Set<string>();
        for (const item of results) {
          answered.add(item.ticketId);
          if (item.status === 'sent') {
            result.sent += 1;
            settled.add(item.ticketId);
          } else if (item.status === 'skipped') {
            result.skipped.push(describe(item, 'Nothing to send.'));
            settled.add(item.ticketId);
          } else {
            result.failed.push(describe(item, 'The provider refused it.'));
          }
        }
        // A ticket the answer says nothing about is reported, not silently left for a retry.
        for (const ticket of batch) {
          if (!answered.has(ticket.id)) {
            result.failed.push({ name: names.get(ticket.id) ?? 'Someone', reason: 'The email service gave no answer for this ticket.' });
          }
        }
      } catch (err) {
        // The answer is lost, not necessarily the request: the server may still be sending that
        // batch. Sending again is still safe -- the server will not email a ticket that is being
        // emailed, or was in the last three minutes (claim_ticket_send).
        result.stopped = err instanceof Error ? err.message : 'The email service stopped responding.';
        break;
      }
      setProgress({ done: Math.min(start + batch.length, targets.length), total: targets.length });
    }

    onBusyChange(false);

    result.retry = targets.filter((ticket) => !settled.has(ticket.id));
    setOutcome(result);
    const parts = [`${plural(result.sent, 'ticket')} emailed`];
    if (result.failed.length) parts.push(`${result.failed.length} failed`);
    if (result.skipped.length) parts.push(`${result.skipped.length} skipped`);
    onSent(
      `${parts.join(', ')}.${
        result.stopped
          ? ' Sending stopped part-way, so some of the rest may not have gone. Sending them again is safe: nobody is emailed twice within three minutes.'
          : ''
      }`,
      !result.stopped && result.failed.length === 0
    );
  };

  /**
   * Tries again only what did not go. A request whose answer was lost looks exactly like one that
   * never arrived, so the Outbox is read first: anyone with a ticket email sent since this drawer
   * first tried them counts as emailed and is left alone. Everyone else is sent again -- including
   * anyone the lost request may still be working on, whom the server itself refuses to email a
   * second time (claim_ticket_send) and reports as skipped. If the Outbox cannot be read, nothing
   * is sent.
   */
  const retry = async (previous: Outcome) => {
    setChecking(true);
    setRecheckError(null);
    // Held open from the check onwards: a retry that has been asked for must not carry on sending
    // behind a panel that was closed while the Outbox was being read.
    onBusyChange(true);
    const went = new Set<string>();
    try {
      for (let start = 0; start < previous.retry.length; start += RECHECK_CHUNK) {
        const ids = previous.retry.slice(start, start + RECHECK_CHUNK).map((ticket) => ticket.id);
        for (const entry of await mailService.listLog({ ticketIds: ids, limit: 1000 })) {
          if (!entry.ticketId || entry.kind !== 'ticket' || entry.status !== 'sent') continue;
          const before = baseline.current.get(entry.ticketId) ?? '';
          if (!before || Date.parse(entry.createdAt) > Date.parse(before)) went.add(entry.ticketId);
        }
      }
    } catch {
      setChecking(false);
      onBusyChange(false);
      setRecheckError(
        `The Outbox could not be checked, so nothing was sent again: ${
          previous.retry.length === 1 ? 'it' : 'some of them'
        } may have gone already. Please try again in a moment.`
      );
      return;
    }
    setChecking(false);

    const pending = previous.retry.filter((ticket) => !went.has(ticket.id));
    const carry = { sent: previous.sent + went.size, skipped: previous.skipped };
    if (pending.length === 0) {
      // They had all gone: only the answers were lost.
      onBusyChange(false);
      setOutcome({ ...carry, failed: [], stopped: null, retry: [] });
      onSent(`${plural(carry.sent, 'ticket')} emailed${carry.skipped.length ? `, ${carry.skipped.length} skipped` : ''}.`, true);
      return;
    }
    await send(pending, carry);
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
        <AdminField
          label="Message"
          hint={
            templateLocked
              ? 'Locked for the rest of this round, so anyone tried again gets this same message.'
              : "The form's ticket template is chosen for you when it has one."
          }
        >
          <AdminSelect value={templateId} onChange={(e) => setTemplateId(e.target.value)} disabled={templateLocked}>
            {templates.map((item) => (
              <option key={item.id} value={item.id}>
                {item.name}
                {item.kind === 'ticket' ? '' : ` (${item.kind} template)`}
              </option>
            ))}
          </AdminSelect>
        </AdminField>
      )}

      {/* The count and the "sent before" warning only before a run. Once it has started the page
          re-reads the email history, and the box would then describe the people just emailed as
          already having their ticket -- read straight after a send, that looks like a second copy
          went out. Who was left out stays visible either way. */}
      {!progress ? (
        <div className="rounded-xl border border-black/5 bg-white px-4 py-3 text-sm text-slate-600">
          <p>
            <span className="font-display text-lg font-bold text-slate-900">{eligible.length}</span>{' '}
            {eligible.length === 1 ? 'person' : 'people'} will be emailed their own ticket and QR.
          </p>
          {leftOut && <p className="mt-1 text-xs text-slate-500">Left out: {leftOut}.</p>}
          {alreadyHandled.length > 0 && (
            <p className="mt-1 text-xs text-amber-700">
              {alreadyHandled.length === 1
                ? eligible.length === 1
                  ? 'This person already had'
                  : 'One of them already had'
                : alreadyHandled.length === eligible.length
                  ? `All ${alreadyHandled.length} already had`
                  : `${alreadyHandled.length} of them already had`}{' '}
              their ticket emailed, or copied out to send by hand, before. This sends{' '}
              {alreadyHandled.length === 1 ? 'that person' : 'them'} another copy, except to an address emailed in the last three
              minutes, which is skipped.
            </p>
          )}
        </div>
      ) : (
        leftOut && <p className="text-xs text-slate-500">Not emailed from here: {leftOut}.</p>
      )}

      <div aria-live="polite" className="flex flex-col gap-3">
        {checking && (
          <p className="flex items-center gap-2 text-sm text-slate-600">
            <Loader2 className="h-4 w-4 animate-spin" /> Checking the Outbox for any that went after all…
          </p>
        )}
        {recheckError && <div className={errorBanner}>{recheckError}</div>}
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
                Sending stopped: {outcome.stopped} The ones counted above went; some of the rest may not have. Use the button
                below for them (you can choose another message first): it checks the Outbox first, and nobody is emailed twice
                within three minutes.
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
        {/* One button in one place throughout, so keyboard focus stays on it as its job changes. */}
        {outcome ? (
          // After a run, only what did not go can be sent again: the people who got theirs are
          // never emailed a second time from here by accident.
          outcome.retry.length > 0 ? (
            <button
              type="button"
              className={`${primaryBtn} ${ariaDisabledLook} flex-1`}
              disabled={!template}
              // Not `disabled` while busy: a focused button that becomes disabled drops keyboard
              // focus to the page behind the panel.
              aria-disabled={busy || undefined}
              onClick={() => {
                if (!busy) void retry(outcome);
              }}
            >
              {checking ? <Loader2 className="h-4 w-4 animate-spin" /> : <RefreshCw className="h-4 w-4" />}
              Try the {outcome.retry.length === 1 ? 'one' : outcome.retry.length} that did not go again
            </button>
          ) : (
            <button type="button" className={`${primaryBtn} flex-1`} onClick={onDone}>
              Done
            </button>
          )
        ) : (
          <button
            type="button"
            className={`${primaryBtn} ${ariaDisabledLook} flex-1`}
            disabled={!template || eligible.length === 0}
            aria-disabled={busy || undefined}
            onClick={() => {
              if (!busy) void send(eligible);
            }}
          >
            {sending ? <Loader2 className="h-4 w-4 animate-spin" /> : <Send className="h-4 w-4" />}
            {sending ? 'Sending…' : `Email ${plural(eligible.length, 'ticket')}`}
          </button>
        )}
        <button type="button" className={actionBtn} onClick={() => void copyAddresses()} disabled={busy}>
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
      {open && <EmailTicketsContent {...rest} onDone={onClose} />}
    </AdminEditDrawer>
  );
}
