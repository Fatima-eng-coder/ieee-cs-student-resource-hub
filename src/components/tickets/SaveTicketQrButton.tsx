import { useEffect, useState } from 'react';
import { Check, Download, Loader2 } from 'lucide-react';
import { formatTicketCode } from '@/config/site';
import { downloadBlob, ticketQrBlob } from '@/utils/qr';

interface SaveTicketQrButtonProps {
  code: string;
  /** Set when the button sits on the dark ticket page, so its focus ring and error stay readable. */
  onDark?: boolean;
  className?: string;
}

/**
 * Saves the ticket's QR as a PNG, so it is in the person's photos and opens with no signal at the
 * venue -- a hall basement is exactly where the ticket link would fail to load.
 *
 * Made at 720 pixels by ticketQrBlob, larger than the one on screen, because a saved image tends
 * to be shown zoomed in or printed.
 */
export default function SaveTicketQrButton({ code, onDark = false, className = '' }: SaveTicketQrButtonProps) {
  const [state, setState] = useState<'idle' | 'busy' | 'saved' | 'failed'>('idle');

  // "Saved" is a confirmation, not a new resting state: the button goes back to being a button.
  useEffect(() => {
    if (state !== 'saved') return;
    const timer = window.setTimeout(() => setState('idle'), 2500);
    return () => window.clearTimeout(timer);
  }, [state]);

  const save = async () => {
    if (state === 'busy') return;
    setState('busy');
    try {
      const blob = await ticketQrBlob(code);
      downloadBlob(blob, `ticket-${formatTicketCode(code)}.png`);
      setState('saved');
    } catch {
      setState('failed');
    }
  };

  return (
    <div className={`flex flex-col ${className}`}>
      <button
        type="button"
        onClick={save}
        disabled={state === 'busy'}
        className={`flex w-full items-center justify-center gap-2 rounded-xl bg-ieee-orange px-5 py-3 text-sm font-semibold text-white shadow-[0_10px_30px_rgba(255,108,12,0.3)] transition hover:bg-ieee-orange-dark focus:outline-none focus-visible:ring-2 focus-visible:ring-ieee-orange focus-visible:ring-offset-2 disabled:cursor-wait disabled:opacity-70 ${
          onDark ? 'focus-visible:ring-offset-ieee-ink' : ''
        }`}
      >
        {state === 'busy' ? (
          <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
        ) : state === 'saved' ? (
          <Check className="h-4 w-4" aria-hidden="true" />
        ) : (
          <Download className="h-4 w-4" aria-hidden="true" />
        )}
        {state === 'saved' ? 'Download started' : 'Save QR image'}
      </button>
      <p
        aria-live="polite"
        className={
          state === 'failed'
            ? `mt-1.5 text-center text-xs font-medium ${onDark ? 'text-rose-300' : 'text-rose-600'}`
            : 'sr-only'
        }
      >
        {state === 'failed'
          ? 'The image could not be saved here. Take a screenshot of your ticket instead.'
          : state === 'saved'
            ? 'The QR image is downloading. Look in your downloads or photos.'
            : ''}
      </p>
    </div>
  );
}
