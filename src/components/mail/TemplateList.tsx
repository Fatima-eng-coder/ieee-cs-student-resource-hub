import { ChevronRight, Loader2, Plus, Sparkles } from 'lucide-react';
import EmptyState from '@/components/ui/EmptyState';
import type { MailTemplate } from '@/types';
import { KindPill } from './MailBits';
import { formatDateTime, primaryButton, secondaryButton } from './mailUi';

interface TemplateListProps {
  templates: MailTemplate[];
  /** Form titles by template id, or null when the forms could not be read. */
  usage: Map<string, string[]> | null;
  creatingStarters: boolean;
  onOpen: (template: MailTemplate) => void;
  onNew: () => void;
  onCreateStarters: () => void;
}

/**
 * Cards rather than a table: there are only ever a handful of templates, and the thing worth
 * reading on each -- the subject line, and which forms send it -- does not fit a narrow column
 * on a phone.
 */
export default function TemplateList({ templates, usage, creatingStarters, onOpen, onNew, onCreateStarters }: TemplateListProps) {
  if (templates.length === 0) {
    return (
      <EmptyState
        icon="mail"
        title="No email templates yet"
        description="Start with the two ready-made ones, a registration confirmation and an event ticket, and change the wording to suit you. Or write your own from a blank page."
        action={
          <div className="flex flex-col items-center gap-2 sm:flex-row">
            <button type="button" onClick={onCreateStarters} disabled={creatingStarters} className={primaryButton}>
              {creatingStarters ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> : <Sparkles className="h-4 w-4" aria-hidden="true" />}
              {creatingStarters ? 'Creating…' : 'Create starter templates'}
            </button>
            <button type="button" onClick={onNew} disabled={creatingStarters} className={secondaryButton}>
              <Plus className="h-4 w-4" aria-hidden="true" /> Start from blank
            </button>
          </div>
        }
      />
    );
  }

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <p className="text-sm text-slate-500">
          {templates.length} {templates.length === 1 ? 'template' : 'templates'}. Choose which one a form sends in the form’s
          settings.
        </p>
        <button type="button" onClick={onNew} className={primaryButton}>
          <Plus className="h-4 w-4" aria-hidden="true" /> New template
        </button>
      </div>

      <ul className="grid gap-3 md:grid-cols-2">
        {templates.map((template) => {
          const forms = usage?.get(template.id) ?? null;
          return (
            <li key={template.id}>
              <button
                type="button"
                onClick={() => onOpen(template)}
                className="group flex h-full w-full items-start gap-3 rounded-2xl border border-black/5 bg-white p-4 text-left shadow-[0_8px_30px_rgba(10,10,12,0.06)] transition hover:border-ieee-orange/30 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ieee-orange"
              >
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="min-w-0 break-words font-display text-[15px] font-bold text-slate-900">{template.name}</span>
                    <KindPill kind={template.kind} />
                  </div>
                  <p className="mt-1.5 line-clamp-2 break-words text-sm text-slate-600">
                    <span className="sr-only">Subject: </span>
                    {template.subject}
                  </p>
                  <p className="mt-2 text-xs text-slate-400">Last edited {formatDateTime(template.updatedAt)}</p>
                  {forms !== null && (
                    <p className={`mt-1 text-xs ${forms.length ? 'text-slate-500' : 'text-slate-400'}`}>
                      {forms.length ? `Used by ${forms.join(', ')}` : 'Not used by any form yet'}
                    </p>
                  )}
                </div>
                <ChevronRight
                  className="mt-1 h-4 w-4 shrink-0 text-slate-300 transition group-hover:text-ieee-orange"
                  aria-hidden="true"
                />
              </button>
            </li>
          );
        })}
      </ul>
    </div>
  );
}
