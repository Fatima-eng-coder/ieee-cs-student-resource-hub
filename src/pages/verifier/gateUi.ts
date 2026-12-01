import type { GateTone } from './gateOutcome';

/*
 * Shared classes for the gate screens. Everything is sized for a thumb: no tap target under 48px
 * high, because the guard is holding the phone in one hand and checking a face with the other
 * person standing right there.
 */

export const gateFocus =
  'focus:outline-none focus-visible:ring-2 focus-visible:ring-ieee-orange focus-visible:ring-offset-2 focus-visible:ring-offset-ieee-ink';

export const gatePrimaryButton = `flex min-h-12 items-center justify-center gap-2 rounded-xl bg-ieee-orange px-5 py-3 text-base font-semibold text-white shadow-[0_10px_30px_rgba(255,108,12,0.3)] transition hover:bg-ieee-orange-dark disabled:cursor-wait disabled:opacity-60 ${gateFocus}`;

export const gateOutlineButton = `flex min-h-12 items-center justify-center gap-2 rounded-xl border border-white/15 bg-white/5 px-4 py-3 text-sm font-semibold text-white/85 transition hover:border-ieee-orange/60 hover:text-white disabled:cursor-wait disabled:opacity-60 ${gateFocus}`;

export const gateCard = 'rounded-2xl border border-white/10 bg-white/[0.04]';

/** The small dot and label colours in the recent list. */
export const TONE_DOT: Record<GateTone, string> = {
  success: 'bg-emerald-400',
  warning: 'bg-amber-400',
  danger: 'bg-rose-500',
  neutral: 'bg-slate-400',
};

export const TONE_TEXT: Record<GateTone, string> = {
  success: 'text-emerald-300',
  warning: 'text-amber-300',
  danger: 'text-rose-300',
  neutral: 'text-slate-300',
};

/**
 * The full-screen result. Solid, saturated colours that read from arm's length in sunlight: a
 * guard should know the answer from the colour alone, before reading a word. Amber carries dark
 * text because white on amber is unreadable outdoors.
 */
export const RESULT_THEME: Record<
  GateTone,
  {
    panel: string;
    muted: string;
    /** The Next button. */
    primary: string;
    /** Corrections and Try again. */
    secondary: string;
    /** The countdown inside the Next button, so it has to contrast with `primary`, not `panel`. */
    bar: string;
    /** Around the photo. */
    frame: string;
    /** A failed correction, which must stand out from the panel colour. */
    alert: string;
  }
> = {
  success: {
    panel: 'bg-emerald-600 text-white',
    muted: 'text-white/85',
    primary:
      'bg-white text-emerald-800 hover:bg-emerald-50 focus-visible:ring-4 focus-visible:ring-white/60 focus-visible:ring-offset-2 focus-visible:ring-offset-emerald-600',
    secondary:
      'border-2 border-white/60 text-white hover:bg-white/10 focus-visible:ring-4 focus-visible:ring-white/60',
    bar: 'bg-emerald-500/70',
    frame: 'ring-white/80',
    alert: 'bg-white/95 text-rose-700',
  },
  warning: {
    panel: 'bg-amber-400 text-slate-950',
    muted: 'text-slate-900/80',
    primary:
      'bg-slate-950 text-amber-300 hover:bg-slate-900 focus-visible:ring-4 focus-visible:ring-slate-950/50 focus-visible:ring-offset-2 focus-visible:ring-offset-amber-400',
    secondary:
      'border-2 border-slate-950/50 text-slate-950 hover:bg-slate-950/10 focus-visible:ring-4 focus-visible:ring-slate-950/40',
    bar: 'bg-amber-300/80',
    frame: 'ring-slate-950/70',
    alert: 'bg-slate-950 text-amber-200',
  },
  danger: {
    panel: 'bg-rose-700 text-white',
    muted: 'text-white/85',
    primary:
      'bg-white text-rose-800 hover:bg-rose-50 focus-visible:ring-4 focus-visible:ring-white/60 focus-visible:ring-offset-2 focus-visible:ring-offset-rose-700',
    secondary:
      'border-2 border-white/60 text-white hover:bg-white/10 focus-visible:ring-4 focus-visible:ring-white/60',
    bar: 'bg-rose-500/60',
    frame: 'ring-white/80',
    alert: 'bg-white/95 text-rose-700',
  },
  neutral: {
    panel: 'bg-slate-700 text-white',
    muted: 'text-white/80',
    primary:
      'bg-white text-slate-900 hover:bg-slate-100 focus-visible:ring-4 focus-visible:ring-white/60 focus-visible:ring-offset-2 focus-visible:ring-offset-slate-700',
    secondary:
      'border-2 border-white/50 text-white hover:bg-white/10 focus-visible:ring-4 focus-visible:ring-white/60',
    bar: 'bg-slate-400/70',
    frame: 'ring-white/70',
    alert: 'bg-white/95 text-rose-700',
  },
};
