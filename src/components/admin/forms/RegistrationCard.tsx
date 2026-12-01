import { useEffect, useState, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import {
  AtSign,
  Camera,
  ExternalLink,
  Mail,
  QrCode,
  RefreshCw,
  TriangleAlert,
  UserRound,
  type LucideIcon,
} from 'lucide-react';
import type { FormPage, MailTemplate, MailTemplateKind } from '@/types';
import { MAIL_PLACEHOLDERS, mailService } from '@/services/mailService';
import { PERSON_ROLES, PERSON_ROLE_LABEL, resolveRoleSources, type PersonRole } from '@/components/admin/forms/personRoles';

/**
 * The builder's "Registration: email & tickets" card: whether a form emails a confirmation,
 * whether it issues QR tickets, which templates those use, and which questions say who the
 * person registering is.
 *
 * Nothing here is sent or issued from the browser. The switches are columns on the form, and the
 * database acts on them when a response is stored (private.after_form_response_insert), so a
 * response that arrives from an old copy of the page open in someone's tab is treated exactly
 * like one from this one.
 */

export interface RegistrationSettings {
  confirmationEmail: boolean;
  /** '' while no template is chosen. */
  confirmationTemplateId: string;
  issueTickets: boolean;
  /** '' while no template is chosen. */
  ticketTemplateId: string;
}

const KIND_ORDER: MailTemplateKind[] = ['confirmation', 'ticket', 'general'];

const KIND_GROUP_LABEL: Record<MailTemplateKind, string> = {
  confirmation: 'Confirmation emails',
  ticket: 'Ticket emails',
  general: 'General emails',
};

/** Placeholders that only fill in when the person has a ticket, read from the template module. */
const TICKET_PLACEHOLDER = new RegExp(
  `\\{\\{\\s*(${MAIL_PLACEHOLDERS.filter((p) => p.needsTicket)
    .map((p) => p.token.replace(/^\{\{|\}\}$/g, ''))
    .join('|')})\\s*\\}\\}`,
  'i'
);

const ROLE_ICON: Record<PersonRole, LucideIcon> = { name: UserRound, email: AtSign, photo: Camera };

const GUESSED_NOTE: Record<PersonRole, string> = {
  name: 'Not marked. Used because its label mentions a name.',
  email: 'Not marked. The first email question is used.',
  photo: 'Not marked. The first image question is used.',
};

const NOTHING_NOTE: Record<PersonRole, string> = {
  name: 'No question. Tickets will show no name.',
  email: 'No question.',
  photo: 'No question. The door check will show no photo.',
};

const selectClass =
  'w-full rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-sm text-slate-700 outline-none transition focus:border-ieee-orange focus-visible:ring-2 focus-visible:ring-ieee-orange/20 sm:max-w-sm';

const linkClass =
  'inline-flex items-center gap-1 rounded text-xs font-semibold text-ieee-orange hover:underline focus:outline-none focus-visible:ring-2 focus-visible:ring-ieee-orange/40';

const quoted = (label: string) => `“${label.trim() || 'Untitled question'}”`;

function TemplatePicker({
  id,
  label,
  hint,
  value,
  onChange,
  templates,
  prefer,
  emptyLabel,
}: {
  id: string;
  label: string;
  hint?: string;
  value: string;
  onChange: (templateId: string) => void;
  templates: MailTemplate[] | null;
  prefer: MailTemplateKind;
  emptyLabel: string;
}) {
  const kinds = [prefer, ...KIND_ORDER.filter((kind) => kind !== prefer)];
  const listed = templates?.some((template) => template.id === value) ?? false;
  const hintId = hint ? `${id}-hint` : undefined;

  return (
    <div className="flex flex-col gap-1.5">
      <label htmlFor={id} className="text-xs font-semibold text-slate-600">
        {label}
      </label>
      <select
        id={id}
        value={value}
        onChange={(event) => onChange(event.target.value)}
        aria-describedby={hintId}
        className={selectClass}
      >
        <option value="">{emptyLabel}</option>
        {/* A saved choice stays selectable while the list is unread, so a failed read can
            never quietly turn into "no template" on the next save. */}
        {value && !listed && (
          <option value={value}>{templates ? 'A template that is no longer listed' : 'The template saved with this form'}</option>
        )}
        {kinds.map((kind) => {
          const group = templates?.filter((template) => template.kind === kind) ?? [];
          if (group.length === 0) return null;
          return (
            <optgroup key={kind} label={KIND_GROUP_LABEL[kind]}>
              {group.map((template) => (
                <option key={template.id} value={template.id}>
                  {template.name}
                </option>
              ))}
            </optgroup>
          );
        })}
      </select>
      {hint && (
        <p id={hintId} className="text-xs text-slate-500">
          {hint}
        </p>
      )}
    </div>
  );
}

function Notice({ tone, children }: { tone: 'warn' | 'info'; children: ReactNode }) {
  return (
    <p
      className={`flex items-start gap-2 rounded-lg px-3 py-2 text-xs font-medium ${
        tone === 'warn' ? 'bg-amber-50 text-amber-800' : 'bg-slate-50 text-slate-600'
      }`}
    >
      {tone === 'warn' && <TriangleAlert className="mt-px h-3.5 w-3.5 shrink-0" aria-hidden="true" />}
      <span>{children}</span>
    </p>
  );
}

export default function RegistrationCard({
  value,
  onChange,
  formId,
  pages,
}: {
  value: RegistrationSettings;
  onChange: (patch: Partial<RegistrationSettings>) => void;
  /** The saved form's id; null until the form has been created. */
  formId: string | null;
  pages: FormPage[];
}) {
  const [templates, setTemplates] = useState<MailTemplate[] | null>(null);
  const [templatesError, setTemplatesError] = useState<string | null>(null);
  const [reloadToken, setReloadToken] = useState(0);

  useEffect(() => {
    let alive = true;
    const read = () => {
      mailService
        .listTemplates()
        .then((rows) => {
          if (!alive) return;
          setTemplates(rows);
          setTemplatesError(null);
        })
        .catch((cause: unknown) => {
          // The list already on screen is kept: it is still the best guess at what exists, and
          // blanking it would show a saved choice as an unknown one.
          if (alive) setTemplatesError(cause instanceof Error ? cause.message : 'The email templates could not be loaded.');
        });
    };

    read();
    // "Manage email templates" opens the Mail page in a new tab, so a template made there is
    // picked up the moment the admin comes back, without a reload that would cost the form.
    window.addEventListener('focus', read);
    return () => {
      alive = false;
      window.removeEventListener('focus', read);
    };
  }, [reloadToken]);

  const sources = resolveRoleSources(pages);
  const mailing = value.confirmationEmail || value.issueTickets;
  const email = sources.email;

  // A confirmation template written for ticketed events, chosen on a form that issues none: the
  // ticket parts render empty, which is worth a word before someone wonders where the QR went.
  const confirmationTemplate = templates?.find((template) => template.id === value.confirmationTemplateId) ?? null;
  const ticketlessTemplate =
    confirmationTemplate &&
    !value.issueTickets &&
    (TICKET_PLACEHOLDER.test(confirmationTemplate.subject) || TICKET_PLACEHOLDER.test(confirmationTemplate.body))
      ? confirmationTemplate
      : null;

  return (
    <section
      aria-labelledby="registration-card-title"
      className="mt-4 rounded-2xl border border-slate-200 bg-white p-5 shadow-sm"
    >
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
        <h2
          id="registration-card-title"
          className="flex items-center gap-2 font-mono text-xs font-semibold uppercase tracking-wide text-slate-500"
        >
          <QrCode className="h-3.5 w-3.5 text-ieee-orange" aria-hidden="true" /> Registration: email &amp; tickets
        </h2>
        {/* A new tab, like every link out of this card: the builder keeps unsaved edits only in
            memory and has no "leave without saving?" guard, so a same-tab link would throw a
            half-built form away. */}
        <Link to="/portal/mail" target="_blank" rel="noopener" className={linkClass}>
          Manage email templates <ExternalLink className="h-3 w-3" aria-hidden="true" />
          <span className="sr-only">(opens in a new tab)</span>
        </Link>
      </div>

      {templatesError ? (
        <div className="mt-3 flex flex-wrap items-center gap-x-3 gap-y-1 rounded-lg bg-rose-50 px-3 py-2 text-xs font-medium text-rose-700">
          <span>{templatesError}</span>
          <button
            type="button"
            onClick={() => setReloadToken((token) => token + 1)}
            className="inline-flex items-center gap-1 rounded font-semibold underline-offset-2 hover:underline focus:outline-none focus-visible:ring-2 focus-visible:ring-rose-300"
          >
            <RefreshCw className="h-3 w-3" aria-hidden="true" /> Try again
          </button>
        </div>
      ) : templates === null ? (
        <p className="mt-3 text-xs text-slate-400">Loading email templates…</p>
      ) : templates.length === 0 ? (
        <p className="mt-3 rounded-lg bg-slate-50 px-3 py-2 text-xs text-slate-600">
          There are no email templates yet.{' '}
          <Link to="/portal/mail" target="_blank" rel="noopener" className={linkClass}>
            Create one on the Mail page <ExternalLink className="h-3 w-3" aria-hidden="true" />
            <span className="sr-only">(opens in a new tab)</span>
          </Link>{' '}
          and it will show up here when you come back to this tab.
        </p>
      ) : null}

      {/* Confirmation email */}
      <div className="mt-4">
        <div className="flex items-start gap-2.5">
          <input
            id="registration-confirmation"
            type="checkbox"
            checked={value.confirmationEmail}
            onChange={(event) => onChange({ confirmationEmail: event.target.checked })}
            aria-describedby="registration-confirmation-hint"
            className="mt-0.5 h-4 w-4 shrink-0 cursor-pointer accent-ieee-orange"
          />
          <div>
            <label
              htmlFor="registration-confirmation"
              className="flex cursor-pointer items-center gap-1.5 text-sm font-semibold text-slate-700"
            >
              <Mail className="h-3.5 w-3.5 shrink-0 text-slate-400" aria-hidden="true" /> Email a confirmation to
              everyone who submits
            </label>
            <p id="registration-confirmation-hint" className="mt-0.5 text-xs text-slate-500">
              Sent as soon as a response is saved. If email sending is not connected yet, it waits on the Mail page
              until it is.
            </p>
          </div>
        </div>

        {value.confirmationEmail && (
          <div className="mt-3 flex flex-col gap-2 sm:pl-7">
            <TemplatePicker
              id="confirmation-template"
              label="Confirmation template"
              value={value.confirmationTemplateId}
              onChange={(confirmationTemplateId) => onChange({ confirmationTemplateId })}
              templates={templates}
              prefer="confirmation"
              emptyLabel="No template chosen"
            />
            {!value.confirmationTemplateId && (
              <Notice tone="warn">
                With no template chosen, no email goes out: each submission is recorded on the Mail page as skipped
                instead.
              </Notice>
            )}
            {ticketlessTemplate && (
              <Notice tone="info">
                {quoted(ticketlessTemplate.name)} has a place for a ticket, but this form does not issue tickets, so
                that part is left out of the email.
              </Notice>
            )}
          </div>
        )}
      </div>

      {/* Tickets */}
      <div className="mt-4 border-t border-slate-100 pt-4">
        <div className="flex items-start gap-2.5">
          <input
            id="registration-tickets"
            type="checkbox"
            checked={value.issueTickets}
            onChange={(event) => onChange({ issueTickets: event.target.checked })}
            aria-describedby="registration-tickets-hint"
            className="mt-0.5 h-4 w-4 shrink-0 cursor-pointer accent-ieee-orange"
          />
          <div>
            <label
              htmlFor="registration-tickets"
              className="flex cursor-pointer items-center gap-1.5 text-sm font-semibold text-slate-700"
            >
              <QrCode className="h-3.5 w-3.5 shrink-0 text-slate-400" aria-hidden="true" /> Issue a QR ticket for
              every registration
            </label>
            <p id="registration-tickets-hint" className="mt-0.5 text-xs text-slate-500">
              Once you save, everyone who registers gets a ticket code and QR. Security staff scan it at the door on
              the verifier page.
            </p>
          </div>
        </div>

        {value.issueTickets && (
          <div className="mt-3 flex flex-col gap-2 sm:pl-7">
            <TemplatePicker
              id="ticket-template"
              label="Template used when emailing tickets"
              hint="Tickets are emailed from the Tickets page, never automatically. A confirmation email can also carry the QR."
              value={value.ticketTemplateId}
              onChange={(ticketTemplateId) => onChange({ ticketTemplateId })}
              templates={templates}
              prefer="ticket"
              emptyLabel="None yet, choose one when sending"
            />
            <p className="text-xs text-slate-500">
              Anyone who registered before tickets were switched on can be given one from the Tickets page.
            </p>
          </div>
        )}

        {formId ? (
          <div className="mt-3 sm:pl-7">
            <Link to={`/portal/tickets?form=${formId}`} target="_blank" rel="noopener" className={linkClass}>
              Open tickets <ExternalLink className="h-3 w-3" aria-hidden="true" />
              <span className="sr-only">(opens in a new tab)</span>
            </Link>
          </div>
        ) : (
          value.issueTickets && <p className="mt-3 text-xs text-slate-400 sm:pl-7">Save the form to open its tickets.</p>
        )}
      </div>

      {/* Who the registration belongs to */}
      <div className="mt-4 border-t border-slate-100 pt-4">
        <h3 className="text-xs font-semibold text-slate-600">Who each response belongs to</h3>
        <p className="mt-0.5 text-xs text-slate-500">
          Tickets, the door check and emails read these answers. Mark a question with &ldquo;This answer is the
          person&rsquo;s&rdquo; on its card below.
        </p>

        <dl className="mt-3 grid gap-2 sm:grid-cols-3">
          {PERSON_ROLES.map((role) => {
            const source = sources[role];
            const Icon = ROLE_ICON[role];
            return (
              <div key={role} className="min-w-0 rounded-xl border border-black/5 bg-slate-50 px-3 py-2.5">
                <dt className="flex items-center gap-1.5 font-mono text-[11px] font-semibold uppercase tracking-wide text-slate-400">
                  <Icon className="h-3 w-3" aria-hidden="true" /> {PERSON_ROLE_LABEL[role]}
                </dt>
                <dd className="mt-1 text-sm">
                  {source ? (
                    <>
                      <span className="block break-words font-medium text-slate-800">{quoted(source.field.label)}</span>
                      {!source.marked && <span className="mt-0.5 block text-[11px] text-slate-500">{GUESSED_NOTE[role]}</span>}
                    </>
                  ) : (
                    <span className="text-xs text-slate-400">{NOTHING_NOTE[role]}</span>
                  )}
                </dd>
              </div>
            );
          })}
        </dl>

        {mailing && !email?.marked && (
          <div className="mt-3">
            <Notice tone="warn">
              {email
                ? `No question is marked as the person’s email, so the first email question, ${quoted(email.field.label)}, is used. If that is left blank, the server falls back to the university email of a student who was signed in when they submitted.`
                : 'No question is marked as the person’s email, and this form has no email question for the server to fall back to. It then uses the university email of a student who was signed in when they submitted, so anyone who submits signed out cannot be emailed. Add an Email question and mark it.'}
            </Notice>
          </div>
        )}

        {mailing && email?.marked && !email.field.required && (
          <div className="mt-3">
            <Notice tone="info">
              {quoted(email.field.label)} is optional. Anyone who leaves it blank is emailed at their university address
              only if they were signed in when they submitted.
            </Notice>
          </div>
        )}
      </div>
    </section>
  );
}
