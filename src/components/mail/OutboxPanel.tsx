import { useId, useMemo, useState } from 'react';
import { Inbox, Loader2, RefreshCw, Search, Send, ShieldAlert } from 'lucide-react';
import { mailService } from '@/services/mailService';
import type { MailConnection, MailLogEntry, MailLogStatus } from '@/types';
import { Banner, StatusPill } from './MailBits';
import { LOG_KIND_LABEL, LOG_STATUSES, LOG_STATUS_LABEL, cardClass, formatDateTime, primaryButton, quietButton, secondaryButton } from './mailUi';

const PAGE = 30;

interface OutboxPanelProps {
  /** Null until read, and after a read that failed: "nothing sent" and "could not look" differ. */
  entries: MailLogEntry[] | null;
  loading: boolean;
  error: string | null;
  connection: MailConnection | null;
  /** Form titles by id, for saying which registration an email belongs to. */
  formTitles: Map<string, string> | null;
  onReload: () => void;
}

/**
 * Everything the site has sent, tried to send, or an admin copied out to send by hand -- the
 * latest 200 of them.
 *
 * The one thing that needs a person here is the queue. Confirmations are queued by the database
 * the moment someone registers, whether or not email is connected yet, so the first day email
 * works there may be a backlog from before; "Send queued confirmations" clears it in one go
 * instead of leaving those people never hearing back.
 */
export default function OutboxPanel({ entries, loading, error, connection, formTitles, onReload }: OutboxPanelProps) {
  const id = useId();
  const [filter, setFilter] = useState<MailLogStatus | 'all'>('all');
  const [query, setQuery] = useState('');
  const [shown, setShown] = useState(PAGE);
  const [flushing, setFlushing] = useState(false);
  const [flushNotice, setFlushNotice] = useState<string | null>(null);
  const [flushError, setFlushError] = useState<string | null>(null);

  const counts = useMemo(() => {
    const tally = new Map<MailLogStatus, number>();
    for (const entry of entries ?? []) tally.set(entry.status, (tally.get(entry.status) ?? 0) + 1);
    return tally;
  }, [entries]);

  // Counted the way the button below works -- it sends waiting confirmations -- so the number
  // in the sentence is the number that will go out.
  const queued = useMemo(
    () => (entries ?? []).filter((entry) => entry.status === 'queued' && entry.kind === 'confirmation').length,
    [entries]
  );
  const connected = Boolean(connection?.configured);
  const total = entries?.length ?? 0;

  const visible = useMemo(() => {
    const needle = query.trim().toLowerCase();
    return (entries ?? []).filter((entry) => {
      if (filter !== 'all' && entry.status !== filter) return false;
      if (!needle) return true;
      const form = entry.formId ? formTitles?.get(entry.formId) ?? '' : '';
      return `${entry.toName} ${entry.toEmail} ${entry.subject} ${form} ${entry.error ?? ''}`.toLowerCase().includes(needle);
    });
  }, [entries, filter, query, formTitles]);

  const page = visible.slice(0, shown);

  const flush = async () => {
    setFlushing(true);
    setFlushError(null);
    setFlushNotice(null);
    try {
      const { sent, failed, remaining, stoppedBecause } = await mailService.flushQueued();
      // What is still waiting, and why the run stopped (a daily limit, the time each run gets).
      const leftOver =
        remaining > 0
          ? ` ${remaining} ${remaining === 1 ? 'is' : 'are'} still waiting${stoppedBecause ? ` — ${stoppedBecause}` : ''}; press Send again later.`
          : '';
      if (sent === 0 && failed === 0 && remaining === 0) setFlushNotice('There was nothing left in the queue to send.');
      else if (failed === 0) setFlushNotice(`Sent ${sent} confirmation ${sent === 1 ? 'email' : 'emails'}.${leftOver}`);
      else {
        // A partly failed run is reported as a problem, not a success with a footnote: the
        // people in the failed rows still have not heard back.
        setFlushError(
          `Sent ${sent}, but ${failed} could not be sent. Choose the Failed filter to see why.${leftOver}`
        );
      }
      onReload();
    } catch (err) {
      setFlushError(err instanceof Error ? err.message : 'The queue could not be sent. Please try again.');
    } finally {
      setFlushing(false);
    }
  };

  const formLine = (entry: MailLogEntry) => (entry.formId ? formTitles?.get(entry.formId) ?? null : null);

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
        <p className="max-w-2xl text-sm text-slate-500">
          The latest 200 emails the site has sent, is waiting to send, or that someone copied out to send by hand.
        </p>
        <button type="button" onClick={onReload} disabled={loading} className={secondaryButton}>
          <RefreshCw className={`h-4 w-4 ${loading ? 'animate-spin' : ''}`} aria-hidden="true" /> Refresh
        </button>
      </div>

      {flushError && <Banner tone="error">{flushError}</Banner>}
      {flushNotice && <Banner tone="success">{flushNotice}</Banner>}

      {queued > 0 && (
        <div className="flex flex-col gap-3 rounded-2xl border border-amber-200 bg-amber-50 px-4 py-3 sm:flex-row sm:items-center sm:justify-between">
          <p className="text-sm text-amber-900">
            <span className="font-semibold">
              {queued} confirmation {queued === 1 ? 'email is' : 'emails are'} waiting to be sent.
            </span>{' '}
            {connected
              ? 'They were queued while email was not working. Send them now so those people hear back.'
              : 'They will be ready to send from here as soon as email is connected.'}
          </p>
          {connected && (
            <button type="button" onClick={() => void flush()} disabled={flushing} className={primaryButton}>
              {flushing ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> : <Send className="h-4 w-4" aria-hidden="true" />}
              {flushing ? 'Sending…' : 'Send queued confirmations'}
            </button>
          )}
        </div>
      )}

      {entries === null && loading ? (
        <div className="h-72 animate-pulse rounded-2xl border border-black/5 bg-white" aria-label="Loading the outbox" />
      ) : entries === null ? (
        <div className={`${cardClass} px-6 py-14 text-center`}>
          <span className="mx-auto mb-3 flex h-12 w-12 items-center justify-center rounded-full bg-rose-50 text-rose-500">
            <ShieldAlert className="h-6 w-6" aria-hidden="true" />
          </span>
          <h3 className="font-display text-base font-bold text-slate-700">The outbox could not be read</h3>
          <p className="mx-auto mt-1 max-w-md text-sm text-slate-500">{error ?? 'Please try again in a moment.'}</p>
          <button type="button" onClick={onReload} disabled={loading} className={`${primaryButton} mt-4`}>
            <RefreshCw className={`h-4 w-4 ${loading ? 'animate-spin' : ''}`} aria-hidden="true" /> Try again
          </button>
        </div>
      ) : (
        <>
          <div className="flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
            <div className="flex flex-wrap gap-1.5" role="group" aria-label="Show emails that are">
              {(['all', ...LOG_STATUSES] as const).map((status) => {
                const count = status === 'all' ? total : counts.get(status) ?? 0;
                if (status !== 'all' && count === 0 && filter !== status) return null;
                const active = filter === status;
                return (
                  <button
                    key={status}
                    type="button"
                    aria-pressed={active}
                    onClick={() => {
                      setFilter(status);
                      setShown(PAGE);
                    }}
                    className={`rounded-lg border px-3 py-1.5 text-xs font-semibold transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ieee-orange ${
                      active
                        ? 'border-ieee-orange bg-ieee-orange/10 text-ieee-orange'
                        : 'border-black/5 bg-white text-slate-500 hover:border-ieee-orange/40 hover:text-ieee-orange'
                    }`}
                  >
                    {status === 'all' ? 'All' : LOG_STATUS_LABEL[status]}
                    <span className="ml-1.5 font-mono text-[10px] opacity-60">{count}</span>
                  </button>
                );
              })}
            </div>
            <label className="flex w-full items-center gap-2 rounded-xl border border-black/10 bg-white px-3 py-2 focus-within:border-ieee-orange focus-within:ring-2 focus-within:ring-ieee-orange/20 lg:max-w-xs">
              <Search className="h-4 w-4 shrink-0 text-slate-400" aria-hidden="true" />
              <span className="sr-only">Search the outbox</span>
              <input
                type="search"
                value={query}
                onChange={(event) => {
                  setQuery(event.target.value);
                  setShown(PAGE);
                }}
                placeholder="Search name, email or subject"
                className="w-full bg-transparent text-sm outline-none placeholder:text-slate-400"
              />
            </label>
          </div>

          {visible.length === 0 ? (
            <div className={`${cardClass} flex flex-col items-center px-6 py-14 text-center`}>
              <span className="mb-3 flex h-12 w-12 items-center justify-center rounded-full bg-slate-100 text-slate-400">
                <Inbox className="h-6 w-6" aria-hidden="true" />
              </span>
              <h3 className="font-display text-base font-bold text-slate-700">
                {total === 0 ? 'Nothing sent yet' : 'Nothing matches'}
              </h3>
              <p className="mt-1 max-w-sm text-sm text-slate-500">
                {total === 0
                  ? 'Confirmation emails, emailed tickets, tests and copied messages will all be listed here.'
                  : 'Try another filter, or clear the search.'}
              </p>
            </div>
          ) : (
            <>
              {/* Cards below the large breakpoint: six columns do not fit a phone, and a table
                  that scrolls sideways hides the status, which is the column that matters. */}
              <ul className="flex flex-col gap-2 lg:hidden">
                {page.map((entry) => (
                  <li key={entry.id} className={`${cardClass} p-4`}>
                    <div className="flex items-start justify-between gap-3">
                      <div className="min-w-0">
                        <p className="truncate text-sm font-semibold text-slate-900">{entry.toName || entry.toEmail || 'No recipient'}</p>
                        {entry.toName && <p className="truncate text-xs text-slate-500">{entry.toEmail || 'No email address'}</p>}
                      </div>
                      <StatusPill status={entry.status} />
                    </div>
                    <p className="mt-2 break-words text-sm text-slate-700">
                      {entry.subject || <span className="italic text-slate-400">No subject</span>}
                    </p>
                    <p className="mt-1 text-xs text-slate-400">
                      {LOG_KIND_LABEL[entry.kind] ?? entry.kind} · {formatDateTime(entry.createdAt)}
                      {formLine(entry) ? ` · ${formLine(entry)}` : ''}
                    </p>
                    {entry.error && <p className="mt-2 break-words rounded-lg bg-rose-50 px-3 py-2 text-xs text-rose-700">{entry.error}</p>}
                  </li>
                ))}
              </ul>

              <div className={`${cardClass} hidden overflow-x-auto lg:block`}>
                <table className="w-full text-left text-sm">
                  <caption className="sr-only">Emails, newest first</caption>
                  <thead className="bg-cream/60 font-mono text-[11px] uppercase tracking-wide text-slate-500">
                    <tr>
                      <th scope="col" className="px-4 py-3 font-semibold">Time</th>
                      <th scope="col" className="px-4 py-3 font-semibold">Recipient</th>
                      <th scope="col" className="px-4 py-3 font-semibold">Subject</th>
                      <th scope="col" className="px-4 py-3 font-semibold">Type</th>
                      <th scope="col" className="px-4 py-3 font-semibold">Status</th>
                      <th scope="col" className="px-4 py-3 font-semibold">Problem</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-black/[0.04]">
                    {page.map((entry) => (
                      <tr key={entry.id} className="align-top transition-colors hover:bg-cream/50">
                        <td className="whitespace-nowrap px-4 py-3 text-xs text-slate-500">
                          {formatDateTime(entry.createdAt)}
                          {entry.sentAt && entry.status !== 'queued' && entry.sentAt !== entry.createdAt && (
                            <span className="block text-[11px] text-slate-400">
                              {entry.status === 'copied' ? 'copied' : 'sent'} {formatDateTime(entry.sentAt)}
                            </span>
                          )}
                        </td>
                        <td className="max-w-[220px] px-4 py-3">
                          <p className="truncate font-medium text-slate-900">{entry.toName || '—'}</p>
                          <p className="truncate text-xs text-slate-500">{entry.toEmail || 'No email address'}</p>
                        </td>
                        <td className="max-w-[320px] px-4 py-3">
                          <p className="line-clamp-2 break-words text-slate-700">{entry.subject || '—'}</p>
                          {formLine(entry) && <p className="truncate text-xs text-slate-400">{formLine(entry)}</p>}
                        </td>
                        <td className="whitespace-nowrap px-4 py-3 text-xs text-slate-600">{LOG_KIND_LABEL[entry.kind] ?? entry.kind}</td>
                        <td className="px-4 py-3">
                          <StatusPill status={entry.status} />
                        </td>
                        <td className="max-w-[280px] px-4 py-3 text-xs">
                          {entry.error ? (
                            <span className="line-clamp-3 break-words text-rose-700" title={entry.error}>
                              {entry.error}
                            </span>
                          ) : (
                            <span className="text-slate-300">—</span>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>

              <div className="flex flex-col items-center gap-2 sm:flex-row sm:justify-between">
                <p id={`${id}-count`} className="font-mono text-[11px] text-slate-400" aria-live="polite">
                  Showing {page.length} of {visible.length}
                </p>
                {visible.length > page.length && (
                  <button type="button" onClick={() => setShown((count) => count + PAGE)} className={quietButton}>
                    Show {Math.min(PAGE, visible.length - page.length)} more
                  </button>
                )}
              </div>
            </>
          )}
        </>
      )}
    </div>
  );
}
