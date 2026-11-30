import { useEffect, useRef, useState } from 'react';
import { motion, useReducedMotion } from 'framer-motion';
import {
  ArrowRight,
  Ban,
  CalendarX,
  CircleAlert,
  CircleCheckBig,
  CircleX,
  LoaderCircle,
  RefreshCw,
  ShieldX,
  TriangleAlert,
  Undo2,
  UserCheck,
  UserRound,
  UserX,
  WifiOff,
  type LucideIcon,
} from 'lucide-react';
import type { TicketStatus } from '@/types';
import { formatTicketCode } from '@/config/site';
import Lightbox from '@/components/ui/Lightbox';
import { VERDICT_TONE, canCorrect, clockTime, howLongAgo, type GateOutcome, type GateSettableStatus } from './gateOutcome';
import { RESULT_THEME } from './gateUi';

/** How long a green "Admitted" stays up before the camera is back, unless the guard holds it. */
const AUTO_NEXT_MS = 4000;

interface Presentation {
  icon: LucideIcon;
  headline: string;
  detail: string;
  /** A second line that needs to stand apart from the first. */
  caution?: string;
}

function present(outcome: GateOutcome, eventTitle: string): Presentation {
  const ticket = outcome.ticket;
  switch (outcome.verdict) {
    case 'admitted':
      return { icon: CircleCheckBig, headline: 'Admitted', detail: 'Checked in just now. Let them in.' };
    case 'already_present': {
      const when = ticket?.statusChangedAt ?? null;
      const by = ticket?.statusChangedBy ? ` by ${ticket.statusChangedBy}` : '';
      return {
        icon: TriangleAlert,
        headline: 'Already checked in',
        detail: when ? `Checked in at ${clockTime(when)} (${howLongAgo(when)})${by}.` : `This ticket was already used${by}.`,
        // The case this answer exists for: a screenshot of one QR passed back down the queue.
        caution: 'One ticket lets in one person. If this is not the person in the photo, do not let them in.',
      };
    }
    case 'cancelled':
      return {
        icon: Ban,
        headline: 'Ticket cancelled',
        detail: 'The organisers cancelled this ticket. Do not let them in. If they think it is a mistake, call an organiser over.',
      };
    case 'wrong_event':
      return {
        icon: CalendarX,
        headline: 'Wrong event',
        detail: `This ticket is for ${ticket?.formTitle || 'a different event'}.${eventTitle ? ` You are checking in ${eventTitle}.` : ''}`,
      };
    case 'not_allowed':
      return {
        icon: ShieldX,
        headline: 'Not allowed',
        detail: outcome.otherEventTitle
          ? `This ticket is for ${outcome.otherEventTitle}, which this account cannot check people in for. Ask a manager if that is a mistake.`
          : 'This ticket is for an event this account cannot check people in for. Ask a manager if that is a mistake.',
      };
    case 'not_found':
      return {
        icon: CircleX,
        headline: 'Not a valid ticket',
        detail: 'No ticket has this code. Ask them to open the ticket from their confirmation email, or type the code printed under the QR.',
      };
    case 'undone':
      return {
        icon: Undo2,
        headline: 'Check-in undone',
        detail: 'They are back to not checked in. Scan the ticket again when they actually come in.',
      };
    case 'absent':
      return {
        icon: UserX,
        headline: 'Marked absent',
        detail: 'Their ticket now shows absent. If they turn up later, scanning it still checks them in.',
      };
    case 'error':
      return {
        icon: WifiOff,
        headline: 'Not checked',
        detail: `${outcome.message ? `${outcome.message} ` : ''}We do not know yet whether this ticket is valid — try again before letting them in.`,
      };
  }
}

const CORRECTIONS: Record<TicketStatus, { status: GateSettableStatus; label: string; icon: LucideIcon }[]> = {
  present: [
    { status: 'pending', label: 'Undo check-in', icon: Undo2 },
    { status: 'absent', label: 'Mark absent', icon: UserX },
  ],
  pending: [
    { status: 'present', label: 'Check in', icon: UserCheck },
    { status: 'absent', label: 'Mark absent', icon: UserX },
  ],
  absent: [
    { status: 'present', label: 'Check in', icon: UserCheck },
    { status: 'pending', label: 'Not checked in', icon: Undo2 },
  ],
  cancelled: [],
};

const secondaryButton =
  'flex min-h-12 items-center justify-center gap-2 rounded-xl px-3 py-2.5 text-sm font-bold transition focus:outline-none disabled:cursor-wait disabled:opacity-60';

/**
 * The answer for one ticket, filling the screen.
 *
 * Full screen and one solid colour because the guard reads it from arm's length while also
 * looking at the person: green in, amber look again, red no, grey "we do not know". The photo is as
 * large as the screen allows, since comparing it with the face in front of them is the whole
 * point of having one, and tapping it opens it full size.
 *
 * Next sits at the bottom where a thumb rests. A green answer moves on by itself after a few
 * seconds so a steady queue needs no taps at all; any touch on the card holds it, because a guard
 * who reaches for the screen is about to do something with it.
 *
 * Remounted for every new scan (keyed on the outcome's id), so the hold and the photo state never
 * carry over from the previous person. A correction keeps the same id and so the same card.
 */
export default function GateResult({
  outcome,
  eventTitle,
  correcting,
  actionError,
  onNext,
  onRetry,
  onSetStatus,
}: {
  outcome: GateOutcome;
  eventTitle: string;
  /** The status a correction is being saved as, while it is. */
  correcting: GateSettableStatus | null;
  actionError: string | null;
  onNext: () => void;
  onRetry: () => void;
  onSetStatus: (status: GateSettableStatus) => void;
}) {
  const reduceMotion = useReducedMotion();
  const [held, setHeld] = useState(false);
  const [photoOpen, setPhotoOpen] = useState(false);
  const [photoFailed, setPhotoFailed] = useState(false);
  const nextRef = useRef<HTMLButtonElement>(null);

  const onNextRef = useRef(onNext);
  useEffect(() => {
    onNextRef.current = onNext;
  }, [onNext]);

  const theme = RESULT_THEME[VERDICT_TONE[outcome.verdict]];
  const { icon: Icon, headline, detail, caution } = present(outcome, eventTitle);
  const ticket = outcome.ticket;
  const corrections = ticket && canCorrect(outcome) ? CORRECTIONS[ticket.status] : [];
  const autoNext = outcome.verdict === 'admitted' && !held && correcting === null && !photoOpen;

  useEffect(() => {
    if (!autoNext) return;
    const timer = window.setTimeout(() => onNextRef.current(), AUTO_NEXT_MS);
    return () => window.clearTimeout(timer);
  }, [autoNext]);

  // Focus on Next, so the answer is announced and Enter moves on. Again after a correction, whose
  // button has just been swapped out from under the focus.
  useEffect(() => {
    nextRef.current?.focus({ preventScroll: true });
  }, [outcome.verdict]);

  useEffect(() => {
    const overflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      document.body.style.overflow = overflow;
    };
  }, []);

  return (
    <motion.div
      role="alertdialog"
      aria-modal="true"
      aria-labelledby="gate-result-title"
      aria-describedby="gate-result-detail"
      initial={reduceMotion ? false : { opacity: 0, scale: 0.97 }}
      animate={{ opacity: 1, scale: 1 }}
      transition={{ duration: 0.16, ease: 'easeOut' }}
      onPointerDownCapture={() => setHeld(true)}
      className={`fixed inset-0 z-50 flex flex-col ${theme.panel}`}
    >
      <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain">
        <div className="mx-auto flex w-full max-w-md flex-col items-center px-5 pb-4 pt-6 text-center sm:pt-10">
          <Icon className="h-14 w-14 shrink-0" strokeWidth={2.25} aria-hidden="true" />
          <h2
            id="gate-result-title"
            className="mt-2 font-display text-[2rem] font-extrabold uppercase leading-none tracking-tight sm:text-5xl"
          >
            {headline}
          </h2>
          <p id="gate-result-detail" className={`mt-3 text-base font-medium leading-snug ${theme.muted}`}>
            {detail}
          </p>

          {ticket && (
            <div className="mt-5">
              {ticket.photoUrl && !photoFailed ? (
                <button
                  type="button"
                  onClick={() => setPhotoOpen(true)}
                  aria-label={`Show the photo of ${ticket.attendeeName} full screen`}
                  className={`block overflow-hidden rounded-2xl ring-4 ${theme.frame} transition focus:outline-none focus-visible:ring-8`}
                >
                  <img
                    src={ticket.photoUrl}
                    alt={`Photo of ${ticket.attendeeName}`}
                    decoding="async"
                    referrerPolicy="no-referrer"
                    onError={() => setPhotoFailed(true)}
                    className="aspect-[3/4] h-[min(40dvh,20rem)] w-auto bg-black/20 object-cover"
                  />
                </button>
              ) : (
                <div className="flex items-center gap-3 rounded-2xl bg-black/15 px-4 py-3 text-left">
                  <UserRound className="h-8 w-8 shrink-0 opacity-80" aria-hidden="true" />
                  <p className="text-sm font-medium">
                    {photoFailed
                      ? 'The photo could not load. Check their student card instead.'
                      : 'No photo on this ticket. Check their student card instead.'}
                  </p>
                </div>
              )}
            </div>
          )}

          {ticket && (
            <p className="mt-4 text-2xl font-bold leading-tight [overflow-wrap:anywhere]">{ticket.attendeeName}</p>
          )}
          <p className={`mt-1 font-mono text-sm tracking-[0.15em] ${theme.muted}`}>
            <span className="sr-only">Ticket code </span>
            {formatTicketCode(outcome.code)}
          </p>

          {caution && <p className="mt-4 rounded-xl bg-black/10 px-4 py-3 text-sm font-semibold leading-snug">{caution}</p>}

          {actionError && (
            <p
              role="alert"
              className={`mt-4 flex w-full items-start gap-2 rounded-xl px-4 py-3 text-left text-sm font-semibold ${theme.alert}`}
            >
              <CircleAlert className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" /> {actionError}
            </p>
          )}
        </div>
      </div>

      <div className="shrink-0 px-5 pb-5 pt-2">
        <div className="mx-auto flex w-full max-w-md flex-col gap-2.5">
          {corrections.length > 0 && (
            <div className="grid grid-cols-2 gap-2.5">
              {corrections.map(({ status, label, icon: CorrectionIcon }) => (
                <button
                  key={status}
                  type="button"
                  onClick={() => onSetStatus(status)}
                  disabled={correcting !== null}
                  className={`${secondaryButton} ${theme.secondary}`}
                >
                  {correcting === status ? (
                    <LoaderCircle className="h-4 w-4 animate-spin" aria-hidden="true" />
                  ) : (
                    <CorrectionIcon className="h-4 w-4" aria-hidden="true" />
                  )}
                  {label}
                </button>
              ))}
            </div>
          )}

          {outcome.verdict === 'error' && (
            <button type="button" onClick={onRetry} className={`${secondaryButton} ${theme.secondary}`}>
              <RefreshCw className="h-4 w-4" aria-hidden="true" /> Try again
            </button>
          )}

          <button
            ref={nextRef}
            type="button"
            onClick={onNext}
            className={`relative flex min-h-16 w-full items-center justify-center gap-2 overflow-hidden rounded-2xl text-lg font-bold transition focus:outline-none ${theme.primary}`}
          >
            Next <ArrowRight className="h-5 w-5" aria-hidden="true" />
            {autoNext && (
              <motion.span
                aria-hidden="true"
                className={`absolute inset-x-0 bottom-0 h-1.5 origin-left ${theme.bar}`}
                initial={{ scaleX: 1 }}
                animate={{ scaleX: 0 }}
                transition={{ duration: AUTO_NEXT_MS / 1000, ease: 'linear' }}
              />
            )}
          </button>

          {outcome.verdict === 'admitted' && (
            <p className={`text-center text-xs font-medium ${theme.muted}`}>
              {autoNext ? 'Back to the camera in a moment. Tap anywhere to hold.' : 'Held. Tap Next when you are ready.'}
            </p>
          )}
        </div>
      </div>

      {ticket?.photoUrl && (
        <Lightbox
          images={[{ id: ticket.id, url: ticket.photoUrl, caption: ticket.attendeeName }]}
          index={photoOpen ? 0 : null}
          onClose={() => setPhotoOpen(false)}
          onIndexChange={() => undefined}
        />
      )}
    </motion.div>
  );
}
