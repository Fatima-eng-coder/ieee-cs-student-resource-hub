import { useId } from 'react';
import { Loader2, RefreshCw, Ticket } from 'lucide-react';
import type { FormDef, FormStatus } from '@/types';
import type { EventsScope } from '@/components/verifiers/verifierFormat';

const statusLabel: Record<FormStatus, string> = {
  draft: 'Draft',
  open: 'Open',
  closed: 'Closed',
};

const radioCard = (checked: boolean) =>
  `flex cursor-pointer items-start gap-3 rounded-xl border p-3 transition focus-within:ring-2 focus-within:ring-ieee-orange/30 ${
    checked ? 'border-ieee-orange/50 bg-ieee-orange/5' : 'border-black/10 bg-white hover:border-ieee-orange/30'
  }`;

function FormChoice({
  form,
  checked,
  onToggle,
}: {
  form: FormDef;
  checked: boolean;
  onToggle: (checked: boolean) => void;
}) {
  return (
    <li>
      <label className="flex cursor-pointer items-start gap-3 rounded-lg px-2 py-2 transition hover:bg-cream/70 focus-within:bg-cream/70">
        <input
          type="checkbox"
          checked={checked}
          onChange={(e) => onToggle(e.target.checked)}
          className="mt-0.5 h-4 w-4 shrink-0 accent-ieee-orange"
        />
        <span className="min-w-0">
          <span className="block break-words text-sm font-medium text-slate-800">
            {form.title.trim() || 'Untitled form'}
          </span>
          <span className="block text-xs text-slate-400">
            {statusLabel[form.status]}
            {form.issueTickets ? ' · Issues tickets' : ''}
          </span>
        </span>
      </label>
    </li>
  );
}

/**
 * Which events a verifier may check people in for.
 *
 * "All" is stored as no list at all, which the gate reads as every form that issues tickets --
 * including ones that start issuing them next month. That is why it is worded as a rule and not
 * as today's list: picking every box below is a different answer, and it will not pick up the
 * next event on its own.
 *
 * Forms with tickets switched off are still offered, below the others, because the gate also
 * shows a form that already has tickets and a manager may set up the door before switching them
 * on. They are kept apart so nobody assigns one and then wonders why it is missing at the gate.
 */
export default function VerifierEventsPicker({
  scope,
  selected,
  forms,
  formsLoading,
  formsError,
  onRetry,
  onChange,
}: {
  scope: EventsScope;
  selected: string[];
  forms: FormDef[] | null;
  formsLoading: boolean;
  formsError: string | null;
  onRetry: () => void;
  onChange: (next: { scope: EventsScope; selected: string[] }) => void;
}) {
  const name = useId();
  const listId = `${name}-forms`;
  const ticketForms = forms?.filter((form) => form.issueTickets) ?? [];
  const otherForms = forms?.filter((form) => !form.issueTickets) ?? [];
  const known = new Set(forms?.map((form) => form.id) ?? []);
  const pickedCount = forms ? selected.filter((id) => known.has(id)).length : selected.length;

  const toggle = (id: string, checked: boolean) => {
    const next = checked ? [...selected.filter((value) => value !== id), id] : selected.filter((value) => value !== id);
    onChange({ scope: 'some', selected: next });
  };

  return (
    <fieldset className="flex flex-col gap-2">
      <legend className="mb-1.5 text-sm font-semibold text-slate-700">Events this login can check</legend>

      <label className={radioCard(scope === 'all')}>
        <input
          type="radio"
          name={name}
          checked={scope === 'all'}
          onChange={() => onChange({ scope: 'all', selected })}
          className="mt-0.5 h-4 w-4 shrink-0 accent-ieee-orange"
        />
        <span>
          <span className="block text-sm font-semibold text-slate-800">All events that issue tickets</span>
          <span className="block text-xs text-slate-500">
            Includes events that switch tickets on later. Simplest for a small team.
          </span>
        </span>
      </label>

      <label className={radioCard(scope === 'some')}>
        <input
          type="radio"
          name={name}
          checked={scope === 'some'}
          onChange={() => onChange({ scope: 'some', selected })}
          aria-controls={scope === 'some' ? listId : undefined}
          className="mt-0.5 h-4 w-4 shrink-0 accent-ieee-orange"
        />
        <span>
          <span className="block text-sm font-semibold text-slate-800">Only the events I pick</span>
          <span className="block text-xs text-slate-500">
            For a bigger event with its own door team. Nothing else shows up at their gate.
          </span>
        </span>
      </label>

      {scope === 'some' && (
        <div id={listId} className="rounded-xl border border-black/10 bg-white">
          {formsLoading && !forms ? (
            <p className="flex items-center gap-2 px-3 py-4 text-sm text-slate-500">
              <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> Loading your forms…
            </p>
          ) : !forms ? (
            <div className="flex flex-col items-start gap-2 px-3 py-3">
              <p role="alert" className="text-sm font-medium text-rose-700">
                {formsError ?? 'The forms could not be loaded.'}
              </p>
              {selected.length > 0 && (
                <p className="text-xs text-slate-500">
                  The {selected.length === 1 ? 'event' : `${selected.length} events`} already chosen will be kept as
                  they are.
                </p>
              )}
              <button
                type="button"
                onClick={onRetry}
                className="inline-flex items-center gap-1.5 rounded-lg border border-black/5 bg-white px-2.5 py-1.5 text-xs font-semibold text-slate-600 transition hover:border-ieee-orange/40 hover:text-ieee-orange focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ieee-orange/40"
              >
                <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" /> Try again
              </button>
            </div>
          ) : forms.length === 0 ? (
            <p className="px-3 py-4 text-sm text-slate-500">
              There are no forms yet. Build a registration form and switch its tickets on first.
            </p>
          ) : (
            <>
              <p className="border-b border-black/5 px-3 py-2 text-xs font-medium text-slate-500" aria-live="polite">
                {pickedCount === 0 ? 'Tick at least one event.' : `${pickedCount} chosen`}
              </p>
              <div className="max-h-72 overflow-y-auto px-1.5 py-1.5">
                {ticketForms.length > 0 && (
                  <>
                    <p className="flex items-center gap-1.5 px-2 pb-1 pt-1.5 font-mono text-[10px] uppercase tracking-wide text-slate-400">
                      <Ticket className="h-3 w-3" aria-hidden="true" /> Issue tickets
                    </p>
                    <ul>
                      {ticketForms.map((form) => (
                        <FormChoice
                          key={form.id}
                          form={form}
                          checked={selected.includes(form.id)}
                          onToggle={(checked) => toggle(form.id, checked)}
                        />
                      ))}
                    </ul>
                  </>
                )}
                {otherForms.length > 0 && (
                  <>
                    <p className="px-2 pb-1 pt-2.5 font-mono text-[10px] uppercase tracking-wide text-slate-400">
                      Tickets switched off
                    </p>
                    <p className="px-2 pb-1 text-xs text-slate-400">
                      These only appear at the gate once they have tickets.
                    </p>
                    <ul>
                      {otherForms.map((form) => (
                        <FormChoice
                          key={form.id}
                          form={form}
                          checked={selected.includes(form.id)}
                          onToggle={(checked) => toggle(form.id, checked)}
                        />
                      ))}
                    </ul>
                  </>
                )}
              </div>
            </>
          )}
        </div>
      )}
    </fieldset>
  );
}
