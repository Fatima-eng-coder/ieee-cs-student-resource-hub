import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { Link, useParams } from 'react-router-dom';
import { motion } from 'framer-motion';
import { AlertCircle, Loader2, Printer, RefreshCw, SunMedium, TicketX } from 'lucide-react';
import type { PublicTicket } from '@/types';
import { ticketsService } from '@/services/ticketsService';
import { formatTicketCode, isTicketCode, normalizeTicketCode } from '@/config/site';
import BrandLogo from '@/components/ui/BrandLogo';
import TicketPass from '@/components/tickets/TicketPass';
import SaveTicketQrButton from '@/components/tickets/SaveTicketQrButton';

type View =
  | { kind: 'loading' }
  | { kind: 'missing' }
  | { kind: 'error'; message: string }
  /** `stale`: the last re-check failed, so the status shown is the one from before it. */
  | { kind: 'ready'; ticket: PublicTicket; stale: boolean };

const SITE_NAME = 'IEEE CS CUI';

/** The outline buttons on the dark page: Print, Try again, Refresh. */
const darkButton =
  'flex items-center justify-center gap-2 rounded-xl border border-white/15 bg-white/5 px-5 py-3 text-sm font-semibold text-white/85 transition hover:border-ieee-orange/60 hover:text-white focus:outline-none focus-visible:ring-2 focus-visible:ring-ieee-orange focus-visible:ring-offset-2 focus-visible:ring-offset-ieee-ink disabled:cursor-wait disabled:opacity-60';

/**
 * What a ticket's QR opens when it is scanned with an ordinary phone camera, and the page an
 * attendee keeps open in the queue.
 *
 * Read through ticket_public(), which anyone may call and which answers only for an exact code: the
 * event, the name on the ticket and its status. It never says whose email or photo is behind it,
 * so a forwarded link or a photographed QR gives away nothing a stranger could not see on the pass.
 */
export default function TicketPage() {
  const { code: rawCode = '' } = useParams();
  // Links get retyped from emails and posters: lower case, dashes, an O for a zero. The same rules
  // the database applies, so a code it would accept is never turned away here first.
  const code = normalizeTicketCode(rawCode);
  const wellFormed = isTicketCode(code);

  const [view, setView] = useState<View>({ kind: 'loading' });
  const [refreshing, setRefreshing] = useState(false);
  /** Bumped by every load and on unmount; an answer that is no longer the latest is dropped. */
  const latestRequest = useRef(0);
  const inFlight = useRef(false);

  /**
   * `quiet` is a re-check: the ticket stays on screen while it runs, and a failure keeps it there
   * marked as possibly out of date. A person standing at the entrance on weak signal must never
   * have their QR replaced by an error message because a background refresh did not get through.
   */
  const load = useCallback(
    async (quiet: boolean) => {
      if (!wellFormed) {
        setView({ kind: 'missing' });
        return;
      }
      // Focus and visibility both fire on the way back to the tab; one read answers both.
      if (quiet && inFlight.current) return;

      const request = ++latestRequest.current;
      inFlight.current = true;
      if (quiet) setRefreshing(true);
      else setView({ kind: 'loading' });

      try {
        const ticket = await ticketsService.getPublic(code);
        if (request !== latestRequest.current) return;
        setView(ticket ? { kind: 'ready', ticket, stale: false } : { kind: 'missing' });
      } catch (cause) {
        if (request !== latestRequest.current) return;
        const message = cause instanceof Error ? cause.message : 'This ticket could not be loaded right now. Please try again.';
        setView((current) => (current.kind === 'ready' ? { ...current, stale: true } : { kind: 'error', message }));
      } finally {
        if (request === latestRequest.current) {
          inFlight.current = false;
          setRefreshing(false);
        }
      }
    },
    [code, wellFormed]
  );

  /*
   * Read on arrival, and again whenever the person comes back to the tab. The usual moment is the
   * entrance: the page was opened in the queue, the phone went into a pocket, the QR was scanned,
   * and the screen they bring back up should now say "Checked in" without them hunting for a
   * reload button. No polling while the tab is in view -- a hall full of open tickets would
   * otherwise be asking the database every few seconds for an answer that rarely changes.
   */
  useEffect(() => {
    void load(false);

    const recheck = () => {
      if (!document.hidden) void load(true);
    };
    document.addEventListener('visibilitychange', recheck);
    window.addEventListener('focus', recheck);

    return () => {
      latestRequest.current += 1;
      inFlight.current = false;
      document.removeEventListener('visibilitychange', recheck);
      window.removeEventListener('focus', recheck);
    };
  }, [load]);

  // The tab title is what shows in the phone's tab switcher, which is how this page is found again.
  useEffect(() => {
    const previous = document.title;
    return () => {
      document.title = previous;
    };
  }, []);

  useEffect(() => {
    document.title =
      view.kind === 'ready'
        ? `Your ticket · ${view.ticket.formTitle} · ${SITE_NAME}`
        : view.kind === 'missing'
          ? `Ticket not found · ${SITE_NAME}`
          : `Your ticket · ${SITE_NAME}`;
  }, [view]);

  return (
    <div className="relative flex min-h-dvh flex-col overflow-hidden bg-ieee-ink text-white print:block print:min-h-0 print:overflow-visible print:bg-white print:text-slate-900">
      {/* ambient -- the same glow and grid as the portal sign-in, so the page reads as ours */}
      <div
        aria-hidden="true"
        className="pointer-events-none absolute -top-32 left-1/2 h-80 w-[44rem] -translate-x-1/2 rounded-full bg-ieee-orange/20 blur-[120px] print:hidden"
      />
      <div
        aria-hidden="true"
        className="pointer-events-none absolute inset-0 opacity-[0.4] print:hidden"
        style={{
          backgroundImage:
            'linear-gradient(rgba(255,255,255,0.04) 1px, transparent 1px), linear-gradient(90deg, rgba(255,255,255,0.04) 1px, transparent 1px)',
          backgroundSize: '64px 64px',
          maskImage: 'radial-gradient(ellipse 70% 60% at 50% 30%, #000 40%, transparent 100%)',
          WebkitMaskImage: 'radial-gradient(ellipse 70% 60% at 50% 30%, #000 40%, transparent 100%)',
        }}
      />

      <header className="relative z-10 print:hidden">
        <div className="mx-auto flex w-full max-w-3xl items-center justify-between gap-3 px-4 py-4 sm:px-6">
          <Link
            to="/"
            className="flex min-w-0 items-center gap-2.5 rounded-xl pr-2 focus:outline-none focus-visible:ring-2 focus-visible:ring-ieee-orange"
          >
            <BrandLogo className="h-9 w-9 shrink-0" />
            <span className="truncate font-display text-sm font-bold tracking-tight text-white">{SITE_NAME}</span>
          </Link>
          <span className="shrink-0 font-mono text-[11px] uppercase tracking-wider text-white/45">Your ticket</span>
        </div>
      </header>

      <main className="relative z-10 flex flex-1 flex-col items-center px-4 pb-14 pt-2 sm:pt-6 print:block print:p-0">
        {view.kind === 'loading' && (
          <div role="status" className="w-full max-w-sm">
            <span className="sr-only">Loading your ticket…</span>
            <div aria-hidden="true" className="animate-pulse">
              <div className="h-36 rounded-t-3xl bg-white/[0.07]" />
              <div className="mt-1 h-[26rem] rounded-b-3xl bg-white/[0.05]" />
            </div>
          </div>
        )}

        {view.kind === 'missing' && (
          <Notice
            icon={<TicketX className="h-7 w-7 text-ieee-orange" aria-hidden="true" />}
            title="We could not find this ticket"
            body={
              <>
                The link may be incomplete, or the ticket may have been removed. Open the link from your
                confirmation email again, or ask the IEEE CS team at the entrance.
                {wellFormed && (
                  <span className="mt-3 block font-mono text-xs tracking-wider text-white/45">
                    Code: {formatTicketCode(code)}
                  </span>
                )}
              </>
            }
            actions={
              <>
                <Link
                  to="/"
                  className="flex items-center justify-center rounded-xl bg-ieee-orange px-5 py-3 text-sm font-semibold text-white shadow-[0_10px_30px_rgba(255,108,12,0.3)] transition hover:bg-ieee-orange-dark focus:outline-none focus-visible:ring-2 focus-visible:ring-ieee-orange focus-visible:ring-offset-2 focus-visible:ring-offset-ieee-ink"
                >
                  Go to the homepage
                </Link>
                <Link to="/forms" className={darkButton}>
                  See open forms
                </Link>
              </>
            }
          />
        )}

        {view.kind === 'error' && (
          <Notice
            icon={<AlertCircle className="h-7 w-7 text-rose-300" aria-hidden="true" />}
            title="Your ticket could not be loaded"
            role="alert"
            body={
              <>
                {view.message} If you are at the entrance with no signal, show the ticket from your
                confirmation email or a screenshot instead.
              </>
            }
            actions={
              <button type="button" onClick={() => void load(false)} className={darkButton}>
                <RefreshCw className="h-4 w-4" aria-hidden="true" /> Try again
              </button>
            }
          />
        )}

        {view.kind === 'ready' && (
          <motion.div
            initial={{ opacity: 0, y: 18 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: 0.4, ease: 'easeOut' }}
            className="flex w-full max-w-sm flex-col items-center print:mx-auto print:block print:max-w-sm"
          >
            <h1 className="sr-only">Your ticket for {view.ticket.formTitle}</h1>
            <TicketPass
              code={view.ticket.code}
              eventTitle={view.ticket.formTitle}
              attendeeName={view.ticket.attendeeName}
              status={view.ticket.status}
              statusChangedAt={view.ticket.statusChangedAt}
            />

            {view.stale && (
              <p
                role="status"
                className="mt-4 flex w-full items-start gap-2 rounded-xl border border-amber-300/30 bg-amber-400/10 px-4 py-3 text-xs leading-relaxed text-amber-100 print:hidden"
              >
                <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
                <span>
                  We could not check for updates just now, so the status above may be out of date. Your QR
                  code still works.
                </span>
              </p>
            )}

            {view.ticket.status !== 'cancelled' && (
              <>
                <p className="mt-5 flex w-full items-start gap-2.5 rounded-xl border border-white/10 bg-white/5 px-4 py-3 text-sm text-white/80 print:hidden">
                  <SunMedium className="mt-0.5 h-5 w-5 shrink-0 text-ieee-orange" aria-hidden="true" />
                  <span>Turn your screen brightness up at the entrance so the QR code scans first time.</span>
                </p>

                <div className="mt-4 grid w-full gap-2.5 sm:grid-cols-2 print:hidden">
                  <SaveTicketQrButton code={view.ticket.code} onDark />
                  <button type="button" onClick={() => window.print()} className={darkButton}>
                    <Printer className="h-4 w-4" aria-hidden="true" /> Print ticket
                  </button>
                </div>
              </>
            )}

            <button
              type="button"
              // Not disabled while checking: a disabled button drops keyboard focus, and a second
              // press is already ignored while the first read is out.
              onClick={() => void load(true)}
              aria-busy={refreshing || undefined}
              className="mt-5 flex items-center gap-2 rounded-lg px-3 py-2 text-xs font-semibold text-white/55 transition hover:text-white focus:outline-none focus-visible:ring-2 focus-visible:ring-ieee-orange print:hidden"
            >
              {refreshing ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
              ) : (
                <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
              )}
              {refreshing ? 'Checking…' : 'Check my status again'}
            </button>
          </motion.div>
        )}
      </main>
    </div>
  );
}

/** The not-found and error screens: one dark card with a message and a way onward. */
function Notice({
  icon,
  title,
  body,
  actions,
  role,
}: {
  icon: ReactNode;
  title: string;
  body: ReactNode;
  actions: ReactNode;
  role?: 'alert';
}) {
  return (
    <motion.div
      initial={{ opacity: 0, y: 18 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: 0.4, ease: 'easeOut' }}
      role={role}
      className="w-full max-w-sm rounded-3xl border border-white/10 bg-white/[0.04] p-6 text-center shadow-2xl backdrop-blur sm:p-8 print:border-slate-200 print:text-slate-900"
    >
      <span className="mx-auto flex h-14 w-14 items-center justify-center rounded-2xl border border-white/10 bg-white/5">
        {icon}
      </span>
      <h1 className="mt-4 font-display text-xl font-bold text-white print:text-slate-900">{title}</h1>
      <p className="mt-2 text-sm leading-relaxed text-white/65 print:text-slate-600">{body}</p>
      <div className="mt-6 flex flex-col gap-2.5">{actions}</div>
    </motion.div>
  );
}
