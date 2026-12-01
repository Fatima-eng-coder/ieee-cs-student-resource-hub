import { useEffect, useState, type ReactNode } from 'react';
import { Check, Copy } from 'lucide-react';
import { copyText } from '@/utils/qr';
import type { MailLogStatus, MailTemplateKind } from '@/types';
import { KIND_LABEL, KIND_TONE, LOG_STATUS_LABEL, LOG_STATUS_TONE } from './mailUi';

export function StatusPill({ status }: { status: MailLogStatus }) {
  return (
    <span
      className={`inline-flex whitespace-nowrap rounded-full border px-2.5 py-0.5 text-xs font-semibold ${
        LOG_STATUS_TONE[status] ?? 'border-slate-300 bg-slate-100 text-slate-700'
      }`}
    >
      {LOG_STATUS_LABEL[status] ?? status}
    </span>
  );
}

export function KindPill({ kind }: { kind: MailTemplateKind }) {
  return (
    <span
      className={`inline-flex whitespace-nowrap rounded-full border px-2 py-0.5 font-mono text-[10px] font-semibold uppercase tracking-wide ${KIND_TONE[kind]}`}
    >
      {KIND_LABEL[kind]}
    </span>
  );
}

/**
 * The portal's inline rose/emerald message. Errors are announced straight away (role="alert"),
 * confirmations politely, so a screen reader hears "Saved" without it cutting across whatever
 * was being read.
 */
export function Banner({ tone, children, className = '' }: { tone: 'error' | 'success'; children: ReactNode; className?: string }) {
  return (
    <div
      role={tone === 'error' ? 'alert' : 'status'}
      className={`rounded-xl border px-4 py-3 text-sm font-medium ${
        tone === 'error' ? 'border-rose-200 bg-rose-50 text-rose-700' : 'border-emerald-200 bg-emerald-50 text-emerald-700'
      } ${className}`}
    >
      {children}
    </div>
  );
}

/**
 * A terminal command with a copy button. Copying beats retyping here: one wrong character in a
 * secret's name and the function starts without its key, with nothing on screen to say why.
 */
export function CopyCommand({ command }: { command: string }) {
  const [state, setState] = useState<'idle' | 'copied' | 'failed'>('idle');

  useEffect(() => {
    if (state === 'idle') return;
    const timer = window.setTimeout(() => setState('idle'), 2000);
    return () => window.clearTimeout(timer);
  }, [state]);

  return (
    <div className="mt-2 flex items-stretch overflow-hidden rounded-xl border border-black/10 bg-ieee-ink text-white">
      <pre className="min-w-0 flex-1 overflow-x-auto px-3.5 py-2.5 font-mono text-xs leading-relaxed">
        <code>{command}</code>
      </pre>
      <button
        type="button"
        onClick={async () => setState((await copyText(command)) ? 'copied' : 'failed')}
        className="flex shrink-0 items-center gap-1.5 border-l border-white/10 px-3 text-xs font-semibold text-white/80 transition hover:bg-white/10 hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ieee-orange"
        aria-label={state === 'copied' ? 'Copied' : 'Copy command'}
      >
        {state === 'copied' ? <Check className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />}
        <span className="hidden sm:inline">{state === 'copied' ? 'Copied' : state === 'failed' ? 'Copy failed' : 'Copy'}</span>
      </button>
      <span className="sr-only" aria-live="polite">
        {state === 'copied' ? 'Command copied' : state === 'failed' ? 'The command could not be copied. Select it and copy it by hand.' : ''}
      </span>
    </div>
  );
}
