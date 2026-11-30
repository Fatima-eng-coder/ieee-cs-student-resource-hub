import { useEffect, useState, type CSSProperties } from 'react';
import { Ban, CircleCheck, Clock, Loader2, UserX, type LucideIcon } from 'lucide-react';
import type { TicketStatus } from '@/types';
import { formatTicketCode, ticketUrl } from '@/config/site';
import { ticketQrDataUrl } from '@/utils/qr';
import BrandLogo from '@/components/ui/BrandLogo';

interface TicketPassProps {
  /** The stored twelve characters; shown grouped, and encoded into the QR as the ticket's link. */
  code: string;
  /** The registration form's title, which is the event as far as the attendee is concerned. */
  eventTitle: string;
  attendeeName?: string | null;
  /**
   * Leave out to show no status at all -- the pass on the registration success screen was issued
   * a second ago, so "not checked in yet" would only be noise there.
   */
  status?: TicketStatus | null;
  statusChangedAt?: string | null;
  className?: string;
}

/**
 * The ticket notches: a quarter circle cut from each corner where the two halves of the pass
 * meet, so together they read as the half-moon bites of a tear-off ticket.
 *
 * Cut with a mask rather than drawn as two circles in the page's colour, because the pass sits on
 * cream on the success screen and on near-black on the ticket page -- a painted circle would only
 * be right on one of them. Each half carries two gradient layers, each covering a little over half
 * the width, so no mask compositing is needed; where masks are not supported the corners simply
 * stay square.
 */
const NOTCH_PX = 13;
function notchMask(edge: 'top' | 'bottom'): CSSProperties {
  const y = edge === 'top' ? '0' : '100%';
  const image =
    `radial-gradient(circle at 0 ${y}, transparent ${NOTCH_PX}px, #000 ${NOTCH_PX + 0.5}px), ` +
    `radial-gradient(circle at 100% ${y}, transparent ${NOTCH_PX}px, #000 ${NOTCH_PX + 0.5}px)`;
  return {
    WebkitMaskImage: image,
    maskImage: image,
    WebkitMaskSize: '51% 100%',
    maskSize: '51% 100%',
    WebkitMaskPosition: 'left, right',
    maskPosition: 'left, right',
    WebkitMaskRepeat: 'no-repeat',
    maskRepeat: 'no-repeat',
  };
}

/** "at 10:42 AM" for today, "on Dec 3 at 10:42 AM" otherwise; empty when the time is unknown. */
function whenText(iso: string | null | undefined): string {
  if (!iso) return '';
  const at = new Date(iso);
  if (Number.isNaN(at.getTime())) return '';
  const time = at.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' });
  if (at.toDateString() === new Date().toDateString()) return ` at ${time}`;
  return ` on ${at.toLocaleDateString('en-US', { month: 'short', day: 'numeric' })} at ${time}`;
}

const STATUS_LOOK: Record<TicketStatus, { icon: LucideIcon; tone: string; title: string; hint?: string }> = {
  pending: {
    icon: Clock,
    tone: 'border-slate-200 bg-slate-50 text-slate-700',
    title: 'Not checked in yet',
    hint: 'Show this QR at the entrance and the team will scan you in.',
  },
  present: {
    icon: CircleCheck,
    tone: 'border-emerald-200 bg-emerald-50 text-emerald-800',
    title: 'Checked in',
    hint: 'You are in. Enjoy the event!',
  },
  absent: {
    icon: UserX,
    tone: 'border-amber-200 bg-amber-50 text-amber-800',
    title: 'Marked absent',
    hint: 'If you are here, show this QR to the team at the entrance and they will fix it.',
  },
  cancelled: {
    icon: Ban,
    tone: 'border-rose-200 bg-rose-50 text-rose-700',
    title: 'This ticket has been cancelled',
    hint: 'It can no longer be used to get in. Contact the IEEE CS team if you think this is a mistake.',
  },
};

/**
 * The QR is drawn here, in the browser, from the code alone -- nothing about the attendee is sent
 * anywhere to make it, and it appears even when the image would otherwise have had to come over a
 * weak signal at the venue.
 */
function useTicketQr(code: string): { src: string | null; failed: boolean } {
  const [state, setState] = useState<{ code: string; src: string | null; failed: boolean }>({
    code: '',
    src: null,
    failed: false,
  });

  useEffect(() => {
    let alive = true;
    // 640 pixels so it stays crisp on a high-density phone screen at the size it is shown.
    ticketQrDataUrl(code, 640)
      .then((src) => {
        if (alive) setState({ code, src, failed: false });
      })
      .catch(() => {
        if (alive) setState({ code, src: null, failed: true });
      });
    return () => {
      alive = false;
    };
  }, [code]);

  // A QR left over from a previous code must never be shown under a new one.
  return state.code === code ? { src: state.src, failed: state.failed } : { src: null, failed: false };
}

/**
 * A ticket as the attendee holds it: the event, their name, the QR the gate scans and the code to
 * read out when a camera will not cooperate. Shared by the registration success screen and the
 * public ticket page so the two can never disagree about what a ticket looks like.
 */
export default function TicketPass({
  code,
  eventTitle,
  attendeeName,
  status,
  statusChangedAt,
  className = '',
}: TicketPassProps) {
  const qr = useTicketQr(code);
  const shownCode = formatTicketCode(code);
  const cancelled = status === 'cancelled';
  const look = status ? STATUS_LOOK[status] : null;
  const StatusIcon = look?.icon;
  const name = attendeeName?.trim() ?? '';

  return (
    <article
      aria-label={`Ticket for ${eventTitle}`}
      className={`w-full max-w-sm break-inside-avoid drop-shadow-[0_18px_34px_rgba(10,10,12,0.16)] [-webkit-print-color-adjust:exact] [print-color-adjust:exact] print:drop-shadow-none ${className}`}
    >
      {/* Top half: who is putting the event on, and which event this gets you into. */}
      <div
        style={notchMask('bottom')}
        // A shade off the page's own near-black, with a hairline edge, so the dark half still has a
        // shape when the pass is shown on the dark ticket page rather than on cream.
        className="relative overflow-hidden rounded-t-3xl bg-gradient-to-br from-[#202027] via-[#141418] to-ieee-ink px-6 pb-6 pt-5 text-white shadow-[inset_0_0_0_1px_rgba(255,255,255,0.08)]"
      >
        <div aria-hidden="true" className="absolute inset-x-0 top-0 h-1.5 bg-ieee-orange" />
        <div
          aria-hidden="true"
          className="pointer-events-none absolute -right-16 -top-20 h-44 w-44 rounded-full bg-ieee-orange/25 blur-3xl"
        />
        <div className="relative flex items-center justify-between gap-3">
          <span className="flex min-w-0 items-center gap-2">
            <BrandLogo className="h-8 w-8 shrink-0" />
            <span className="truncate font-display text-sm font-bold tracking-tight">IEEE CS CUI</span>
          </span>
          <span className="shrink-0 rounded-full border border-ieee-orange/40 bg-ieee-orange/15 px-2.5 py-1 font-mono text-[10px] font-semibold uppercase tracking-[0.18em] text-ieee-orange">
            Event pass
          </span>
        </div>
        <p className="relative mt-5 font-mono text-[10px] uppercase tracking-[0.2em] text-white/45">Event</p>
        <h2 className="relative mt-1 break-words font-display text-xl font-bold leading-snug sm:text-2xl">{eventTitle}</h2>
      </div>

      {/* Bottom half: the person, the QR and the code. */}
      <div style={notchMask('top')} className="rounded-b-3xl bg-white px-5 pb-6 pt-0 text-slate-900 sm:px-6">
        <div aria-hidden="true" className="mx-3 border-t-2 border-dashed border-slate-200" />

        {name && (
          <div className="pt-5 text-center">
            <p className="font-mono text-[10px] uppercase tracking-[0.2em] text-slate-400">Attendee</p>
            <p className="mt-1 break-words font-display text-lg font-bold leading-snug text-slate-900">{name}</p>
          </div>
        )}

        <div className={`relative mx-auto w-full max-w-[20rem] ${name ? 'mt-4' : 'mt-6'}`}>
          <div className="aspect-square w-full overflow-hidden rounded-2xl border border-black/5 bg-white">
            {qr.src ? (
              <img
                src={qr.src}
                width={640}
                height={640}
                alt={cancelled ? '' : `QR code for ticket ${shownCode}`}
                aria-hidden={cancelled || undefined}
                // Hard pixel edges: smoothing a scaled-up QR blurs its modules and slows the scan. A
                // cancelled ticket's QR is blurred as well as faded, so it cannot be scanned in by
                // mistake while the pass still shows which ticket it was.
                className={`h-full w-full [image-rendering:pixelated] ${cancelled ? 'opacity-20 blur-[3px] grayscale' : ''}`}
              />
            ) : qr.failed ? (
              <div className="flex h-full w-full flex-col items-center justify-center gap-2 bg-slate-50 px-6 text-center text-sm text-slate-500">
                The QR code could not be drawn on this device. Read the ticket code below to the team at the
                entrance instead.
              </div>
            ) : (
              <div role="status" className="flex h-full w-full items-center justify-center bg-slate-50">
                <Loader2 className="h-6 w-6 animate-spin text-ieee-orange" aria-hidden="true" />
                <span className="sr-only">Drawing your QR code…</span>
              </div>
            )}
          </div>
          {cancelled && (
            <div className="absolute inset-0 flex items-center justify-center p-6">
              <span className="flex items-center gap-2 rounded-full bg-rose-600 px-4 py-2 font-mono text-xs font-semibold uppercase tracking-[0.18em] text-white shadow-lg">
                <Ban className="h-4 w-4" aria-hidden="true" /> Cancelled
              </span>
            </div>
          )}
        </div>

        <div className="mt-4 text-center">
          <p className="font-mono text-[10px] uppercase tracking-[0.2em] text-slate-400">Ticket code</p>
          <p
            className={`mt-1 select-all font-mono text-xl font-semibold tracking-[0.14em] sm:text-2xl ${
              cancelled ? 'text-slate-400 line-through' : 'text-slate-900'
            }`}
          >
            {shownCode}
          </p>
        </div>

        {look && (
          <div
            role="status"
            className={`mt-5 flex items-start gap-3 rounded-2xl border px-4 py-3 text-left ${look.tone}`}
          >
            {StatusIcon && <StatusIcon className="mt-0.5 h-5 w-5 shrink-0" aria-hidden="true" />}
            <div className="min-w-0">
              <p className="text-sm font-semibold">
                {look.title}
                {status === 'present' && whenText(statusChangedAt)}
              </p>
              {look.hint && <p className="mt-0.5 text-xs opacity-80">{look.hint}</p>}
            </div>
          </div>
        )}

        <p className="mt-5 break-all text-center font-mono text-[10px] text-slate-400">
          {ticketUrl(code).replace(/^https?:\/\//, '')}
        </p>
      </div>
    </article>
  );
}
