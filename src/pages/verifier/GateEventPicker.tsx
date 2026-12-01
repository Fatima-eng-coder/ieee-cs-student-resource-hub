import { CalendarCheck, CalendarX, ChevronRight, CircleAlert, LoaderCircle, RefreshCw } from 'lucide-react';
import type { GateForm } from '@/types';
import { gateCard, gateFocus, gateOutlineButton } from './gateUi';

/**
 * Which event this phone is checking people in for.
 *
 * Every scan is checked against one event, so a ticket for tomorrow's workshop is caught at
 * today's seminar instead of being waved through. The list is whatever the account may work:
 * every form that issues tickets, or only the ones a manager ticked for this account.
 */
export default function GateEventPicker({
  forms,
  currentId,
  refreshing,
  error,
  onPick,
  onRefresh,
  onCancel,
}: {
  forms: GateForm[];
  currentId: string | null;
  refreshing: boolean;
  error: string | null;
  onPick: (formId: string) => void;
  onRefresh: () => void;
  /** Present when switching away from an event, to go back to it unchanged. */
  onCancel?: () => void;
}) {
  const refreshButton = (label: string) => (
    <button type="button" onClick={onRefresh} disabled={refreshing} className={gateOutlineButton}>
      {refreshing ? (
        <LoaderCircle className="h-4 w-4 animate-spin" aria-hidden="true" />
      ) : (
        <RefreshCw className="h-4 w-4" aria-hidden="true" />
      )}
      {refreshing ? 'Checking…' : label}
    </button>
  );

  const errorBanner = error && (
    <p role="alert" className="flex items-start gap-2 rounded-xl border border-rose-400/30 bg-rose-500/10 px-4 py-3 text-sm text-rose-100">
      <CircleAlert className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" /> {error}
    </p>
  );

  if (forms.length === 0) {
    return (
      <section aria-labelledby="gate-no-events" className={`${gateCard} p-6 text-center`}>
        <span className="mx-auto flex h-14 w-14 items-center justify-center rounded-2xl bg-white/5">
          <CalendarX className="h-7 w-7 text-ieee-orange" aria-hidden="true" />
        </span>
        <h2 id="gate-no-events" className="mt-4 font-display text-xl font-bold text-white">
          No events to check in yet
        </h2>
        <p className="mt-2 text-sm leading-relaxed text-white/70">
          This account has no events to work. A manager needs to turn on tickets for a registration form, or give
          this account access to the event, in the portal. Once they have, tap Check again.
        </p>
        <div className="mt-5 flex flex-col gap-3">
          {errorBanner}
          {refreshButton('Check again')}
        </div>
      </section>
    );
  }

  return (
    <section aria-labelledby="gate-pick-event" className="flex flex-col gap-4">
      <div>
        <h2 id="gate-pick-event" className="font-display text-xl font-bold text-white">
          Which event are you checking in?
        </h2>
        <p className="mt-1 text-sm text-white/60">Tickets for any other event will be turned away.</p>
      </div>

      <ul className="flex flex-col gap-2.5">
        {forms.map((form) => {
          const current = form.id === currentId;
          return (
            <li key={form.id}>
              <button
                type="button"
                onClick={() => onPick(form.id)}
                aria-current={current ? 'true' : undefined}
                className={`flex min-h-16 w-full items-center gap-3 rounded-2xl border px-4 py-3 text-left transition ${
                  current
                    ? 'border-ieee-orange/70 bg-ieee-orange/15'
                    : 'border-white/10 bg-white/[0.04] hover:border-ieee-orange/50 hover:bg-white/[0.07]'
                } ${gateFocus}`}
              >
                <CalendarCheck
                  className={`h-5 w-5 shrink-0 ${current ? 'text-ieee-orange' : 'text-white/50'}`}
                  aria-hidden="true"
                />
                <span className="min-w-0 flex-1">
                  <span className="block text-base font-semibold text-white [overflow-wrap:anywhere]">{form.title}</span>
                  {current && <span className="mt-0.5 block text-xs font-medium text-ieee-orange">Current event</span>}
                </span>
                <ChevronRight className="h-5 w-5 shrink-0 text-white/40" aria-hidden="true" />
              </button>
            </li>
          );
        })}
      </ul>

      {errorBanner}

      <p className="text-sm text-white/55">
        Event missing? Ask a manager to give this account access, then refresh the list.
      </p>
      <div className="grid gap-2.5 sm:grid-cols-2">
        {refreshButton('Refresh list')}
        {onCancel && (
          <button type="button" onClick={onCancel} className={gateOutlineButton}>
            Back to scanning
          </button>
        )}
      </div>
    </section>
  );
}
