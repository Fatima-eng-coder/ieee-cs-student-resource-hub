import { useEffect, useRef, useState } from 'react';
import { Check, Copy, X } from 'lucide-react';
import { copyText } from '@/utils/qr';

type CopyState = 'idle' | 'copied' | 'failed';

const baseClass =
  'inline-flex shrink-0 items-center justify-center gap-1.5 border font-semibold transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ieee-orange/40 disabled:cursor-not-allowed disabled:opacity-50';

const sizeClass = {
  sm: 'rounded-lg px-2.5 py-1.5 text-xs',
  md: 'rounded-xl px-4 py-2.5 text-sm',
  icon: 'h-8 w-8 rounded-lg',
};

const idleClass = {
  quiet: 'border-black/5 bg-white text-slate-600 hover:border-ieee-orange/40 hover:text-ieee-orange',
  primary: 'border-ieee-orange bg-ieee-orange text-white shadow-sm hover:bg-ieee-orange-dark',
};

const stateClass: Record<Exclude<CopyState, 'idle'>, string> = {
  copied: 'border-emerald-200 bg-emerald-50 text-emerald-700',
  failed: 'border-rose-200 bg-rose-50 text-rose-700',
};

/**
 * A copy button that says whether the copy worked.
 *
 * The clipboard is refused often enough to matter -- an embedded browser, a page opened over
 * plain http, a permissions prompt dismissed -- and a button that flashes "Copied" either way
 * leaves a manager pasting an empty message to the gate. So a failure is said out loud, with
 * what to do instead, and the result is also announced for screen readers, which would not
 * otherwise notice a label changing under the focus.
 */
export default function CopyButton({
  text,
  what,
  label = 'Copy',
  iconOnly = false,
  disabled = false,
  variant = 'quiet',
  size = 'sm',
  className = '',
  onCopied,
}: {
  text: string;
  /** What is being copied, for the tooltip and screen readers: "the gate link". */
  what: string;
  label?: string;
  iconOnly?: boolean;
  disabled?: boolean;
  variant?: 'quiet' | 'primary';
  size?: 'sm' | 'md';
  className?: string;
  /** Called after a copy that worked. */
  onCopied?: () => void;
}) {
  const [state, setState] = useState<CopyState>('idle');
  const timer = useRef<number | null>(null);

  useEffect(
    () => () => {
      if (timer.current !== null) window.clearTimeout(timer.current);
    },
    [],
  );

  const copy = async () => {
    const ok = await copyText(text);
    setState(ok ? 'copied' : 'failed');
    if (ok) onCopied?.();
    if (timer.current !== null) window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => setState('idle'), ok ? 2000 : 4000);
  };

  const Glyph = state === 'copied' ? Check : state === 'failed' ? X : Copy;
  const shown = state === 'copied' ? 'Copied' : state === 'failed' ? 'Copy failed' : label;

  return (
    <>
      <button
        type="button"
        onClick={() => void copy()}
        disabled={disabled || !text}
        title={`Copy ${what}`}
        aria-label={iconOnly ? `Copy ${what}` : undefined}
        className={`${baseClass} ${sizeClass[iconOnly ? 'icon' : size]} ${state === 'idle' ? idleClass[variant] : stateClass[state]} ${className}`}
      >
        <Glyph className={size === 'md' && !iconOnly ? 'h-4 w-4' : 'h-3.5 w-3.5'} aria-hidden="true" />
        {!iconOnly && shown}
      </button>
      <span role="status" className="sr-only">
        {state === 'copied'
          ? `Copied ${what}.`
          : state === 'failed'
            ? `Could not copy ${what}. Select it and copy it by hand.`
            : ''}
      </span>
    </>
  );
}
