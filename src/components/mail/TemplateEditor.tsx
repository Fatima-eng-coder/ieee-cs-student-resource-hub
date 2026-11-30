import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { motion } from 'framer-motion';
import { useBlocker } from 'react-router-dom';
import { Eye, Loader2, PenLine, Send, Ticket, Trash2, TriangleAlert, X } from 'lucide-react';
import { AdminField, AdminSelect } from '@/components/admin/AdminField';
import ConfirmModal from '@/components/ui/ConfirmModal';
import { MAIL_PLACEHOLDERS, brandingFrom, mailService } from '@/services/mailService';
import { ticketQrDataUrl } from '@/utils/qr';
import type { MailConnection, MailSettings, MailTemplate, MailTemplateKind } from '@/types';
import { renderMail } from '../../../supabase/functions/_shared/mailTemplate';
import MailPreview from './MailPreview';
import { Banner } from './MailBits';
import {
  KIND_HELP,
  KIND_LABEL,
  SAMPLE_TICKET_CODE,
  dangerButton,
  fieldClass,
  isEmailAddress,
  primaryButton,
  sampleMailContext,
  secondaryButton,
  templateWarnings,
} from './mailUi';

type Draft = Pick<MailTemplate, 'name' | 'kind' | 'subject' | 'body'>;
type Placeholder = (typeof MAIL_PLACEHOLDERS)[number];

/** A new template opens with the greeting and sign-off already there; the middle is theirs. */
const BLANK: Draft = {
  name: '',
  kind: 'confirmation',
  subject: '',
  body: 'Hi {{first_name}},\n\n\n\nRegards,\n{{society}}',
};

const KINDS: MailTemplateKind[] = ['confirmation', 'ticket', 'general'];

const toDraft = (template: MailTemplate): Draft => ({
  name: template.name,
  kind: template.kind,
  subject: template.subject,
  body: template.body,
});

const sameDraft = (a: Draft, b: Draft) => a.name === b.name && a.kind === b.kind && a.subject === b.subject && a.body === b.body;

interface TemplateEditorProps {
  /** Null to write a new one. */
  template: MailTemplate | null;
  /** The saved branding: the preview shows what will actually be sent, not unsaved edits. */
  settings: MailSettings;
  connection: MailConnection | null;
  /** Titles of the forms that use this template, or null when the forms could not be read. */
  usedBy: string[] | null;
  defaultTestAddress: string;
  onClose: () => void;
  onSaved: (template: MailTemplate) => void;
  onDeleted: (id: string) => void;
}

/**
 * Writing a template, with the finished email beside it.
 *
 * A wide panel rather than the portal's usual drawer: the preview has to be wide enough to show
 * the desktop layout for real, and seeing the email while writing it is the whole point -- the
 * syntax is small, but "does the ticket box land where I think" is only answered by looking. On a
 * phone the two halves become a Write / Preview switch instead of one very long scroll.
 */
export default function TemplateEditor({
  template,
  settings,
  connection,
  usedBy,
  defaultTestAddress,
  onClose,
  onSaved,
  onDeleted,
}: TemplateEditorProps) {
  const id = useId();
  /** The version in the database. Starts as the one opened, and follows every save. */
  const [saved, setSaved] = useState<MailTemplate | null>(template);
  const [draft, setDraft] = useState<Draft>(() => (template ? toDraft(template) : BLANK));
  const [pane, setPane] = useState<'write' | 'preview'>('write');
  const [saving, setSaving] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [confirmDiscard, setConfirmDiscard] = useState(false);
  const [testTo, setTestTo] = useState(defaultTestAddress);
  const [testing, setTesting] = useState(false);
  const [testResult, setTestResult] = useState<{ tone: 'error' | 'success'; text: string } | null>(null);
  const [qrUrl, setQrUrl] = useState<string | null>(null);

  const nameRef = useRef<HTMLInputElement>(null);
  const headingRef = useRef<HTMLHeadingElement>(null);
  const subjectRef = useRef<HTMLInputElement>(null);
  const bodyRef = useRef<HTMLTextAreaElement>(null);
  /**
   * Which box a placeholder chip writes into: the last one the admin was typing in. Clicking a
   * chip moves focus to the chip, so "the focused field" is always the button by then; the boxes
   * keep their own cursor position, which is what the insert reads.
   */
  const lastField = useRef<'subject' | 'body'>('body');
  const touched = useRef({ subject: false, body: false });

  const dirty = !sameDraft(draft, saved ? toDraft(saved) : BLANK);

  // Leaving with unsaved words is asked about however it happens: the close button and Escape
  // (requestClose below), a reload or closing the tab (the browser's own prompt), or a link
  // elsewhere in the portal (the router's blocker). Only a change of page counts, so the mail
  // page's own ?tab= updates pass straight through.
  useEffect(() => {
    if (!dirty) return;
    const warn = (event: BeforeUnloadEvent) => event.preventDefault();
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [dirty]);
  const blocker = useBlocker(({ currentLocation, nextLocation }) => dirty && currentLocation.pathname !== nextLocation.pathname);
  const panelRef = useRef<HTMLDivElement>(null);

  // The sample ticket's QR, drawn once. The preview shows without it until it is ready.
  useEffect(() => {
    let alive = true;
    ticketQrDataUrl(SAMPLE_TICKET_CODE, 440)
      .then((url) => {
        if (alive) setQrUrl(url);
      })
      .catch(() => {
        // The ticket box still shows its code and link without the picture.
      });
    return () => {
      alive = false;
    };
  }, []);

  /**
   * The preview follows the typing a quarter-second behind. Every new srcDoc reloads the frame,
   * and reloading on every keystroke makes it flash and jump back to the top while someone is
   * mid-sentence.
   */
  const [previewDraft, setPreviewDraft] = useState<Draft>(draft);
  useEffect(() => {
    const timer = window.setTimeout(() => setPreviewDraft(draft), 250);
    return () => window.clearTimeout(timer);
  }, [draft]);

  const rendered = useMemo(
    () =>
      renderMail(
        { subject: previewDraft.subject, body: previewDraft.body },
        brandingFrom(settings),
        sampleMailContext(qrUrl, previewDraft)
      ),
    [previewDraft, settings, qrUrl]
  );

  const warnings = useMemo(() => templateWarnings(draft), [draft]);

  // Focus lands inside the panel when it opens and goes back to whatever opened it when it closes,
  // so a keyboard user is never left on the page underneath the backdrop. Decided once, from how
  // the editor was opened: the template prop follows every save and must not pull focus again.
  const openedAsNew = useRef(template === null);
  useEffect(() => {
    const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const frame = window.requestAnimationFrame(() => {
      if (openedAsNew.current) nameRef.current?.focus();
      else headingRef.current?.focus();
    });
    return () => {
      window.cancelAnimationFrame(frame);
      opener?.focus();
    };
  }, []);

  const update = (patch: Partial<Draft>) => {
    setDraft((current) => ({ ...current, ...patch }));
    setNotice(null);
    setTestResult(null);
  };

  const requestClose = () => {
    if (saving || deleting) return;
    if (dirty) setConfirmDiscard(true);
    else onClose();
  };

  const save = async () => {
    if (saving) return;
    if (!draft.name.trim()) return setFormError('Please give the template a name, so you can find it again.');
    if (!draft.subject.trim()) return setFormError('Please write a subject line.');
    if (!draft.body.trim()) return setFormError('Please write the message.');

    setSaving(true);
    setFormError(null);
    setNotice(null);
    try {
      const result = saved ? await mailService.updateTemplate(saved.id, draft) : await mailService.createTemplate(draft);
      setNotice(saved ? 'Changes saved.' : 'Template created. You can send yourself a test now.');
      setSaved(result);
      setDraft(toDraft(result));
      onSaved(result);
    } catch (err) {
      setFormError(err instanceof Error ? err.message : 'The template could not be saved. Please try again.');
    } finally {
      setSaving(false);
    }
  };

  const remove = async () => {
    if (!saved) return;
    setDeleting(true);
    setFormError(null);
    try {
      await mailService.deleteTemplate(saved.id);
      setConfirmDelete(false);
      onDeleted(saved.id);
    } catch (err) {
      setConfirmDelete(false);
      setFormError(err instanceof Error ? err.message : 'The template could not be deleted. Please try again.');
      setDeleting(false);
    }
  };

  // Escape closes whatever is on top: a confirmation first, then the panel. Ctrl/Cmd+S saves,
  // because people who write in an editor reach for it, and the browser's own "save page" here
  // would be no use to anyone. Read through a ref so the listener is added once, not per keystroke.
  const keyHandler = useRef<(event: KeyboardEvent) => void>(() => {});
  useEffect(() => {
    keyHandler.current = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        if (confirmDelete) setConfirmDelete(false);
        else if (confirmDiscard) setConfirmDiscard(false);
        else if (blocker.state !== 'blocked') requestClose();
      } else if (event.key === 'Tab' && !confirmDelete && !confirmDiscard && blocker.state !== 'blocked') {
        // The panel is modal: Tab cycles inside it instead of wandering to the page underneath.
        const panel = panelRef.current;
        if (!panel) return;
        const focusable = Array.from(
          panel.querySelectorAll<HTMLElement>(
            'a[href],button:not([disabled]),input:not([disabled]),select:not([disabled]),textarea:not([disabled]),iframe,[tabindex]:not([tabindex="-1"])'
          )
        ).filter((element) => element.offsetParent !== null || element === document.activeElement);
        if (focusable.length === 0) return;
        const first = focusable[0];
        const last = focusable[focusable.length - 1];
        const active = document.activeElement;
        if (event.shiftKey && (active === first || !panel.contains(active))) {
          event.preventDefault();
          last.focus();
        } else if (!event.shiftKey && (active === last || !panel.contains(active))) {
          event.preventDefault();
          first.focus();
        }
      } else if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 's') {
        event.preventDefault();
        if (!confirmDelete && !confirmDiscard && (dirty || !saved)) void save();
      }
    };
  });
  useEffect(() => {
    const listener = (event: KeyboardEvent) => keyHandler.current(event);
    document.addEventListener('keydown', listener);
    return () => document.removeEventListener('keydown', listener);
  }, []);

  /**
   * Puts a placeholder where the cursor was. Block placeholders (the QR, the logo) always go in
   * the message and get a line of their own, because that is the only place the renderer reads
   * them -- typed mid-sentence they would be sent as the literal braces.
   */
  const insert = (placeholder: Placeholder) => {
    const target = placeholder.block ? 'body' : lastField.current;
    const element = target === 'subject' ? subjectRef.current : bodyRef.current;
    const value = target === 'subject' ? draft.subject : draft.body;
    // A box nobody has clicked into has no cursor worth honouring; the end is the natural place.
    const start = touched.current[target] && element ? element.selectionStart ?? value.length : value.length;
    const end = touched.current[target] && element ? element.selectionEnd ?? start : start;

    let text = placeholder.token;
    if (placeholder.block) {
      const before = value.slice(0, start);
      const after = value.slice(end);
      if (before && !before.endsWith('\n')) text = `\n${text}`;
      if (!after.startsWith('\n')) text = `${text}\n`;
    }

    const next = value.slice(0, start) + text + value.slice(end);
    update(target === 'subject' ? { subject: next } : { body: next });

    // For {{answer:Question}} the word "Question" is selected, so typing the real label replaces it.
    const stand = text.indexOf('Question');
    const selectFrom = stand >= 0 ? start + stand : start + text.length;
    const selectTo = stand >= 0 ? selectFrom + 'Question'.length : selectFrom;
    window.requestAnimationFrame(() => {
      if (!element) return;
      element.focus();
      element.setSelectionRange(selectFrom, selectTo);
      touched.current[target] = true;
    });
  };

  const testBlocked = !connection
    ? 'Checking whether email is connected…'
    : !connection.configured
      ? 'Email is not connected yet, so a test cannot be sent. The steps are under “How to connect email” at the top of this page.'
      : !saved
        ? 'Save the template first; the test uses the saved version.'
        : dirty
          ? 'Save your changes first; the test uses the saved version.'
          : null;

  const sendTest = async () => {
    if (!saved || testBlocked) return;
    const to = testTo.trim();
    if (!isEmailAddress(to)) {
      setTestResult({ tone: 'error', text: 'Please enter the email address to send the test to.' });
      return;
    }
    setTesting(true);
    setTestResult(null);
    try {
      await mailService.sendTest(saved.id, to);
      setTestResult({ tone: 'success', text: `Test sent to ${to}. It can take a minute to arrive, so check the spam folder too.` });
    } catch (err) {
      setTestResult({ tone: 'error', text: err instanceof Error ? err.message : 'The test could not be sent. Please try again.' });
    } finally {
      setTesting(false);
    }
  };

  const titleId = `${id}-title`;
  const usedByText =
    usedBy && usedBy.length > 0
      ? `${usedBy.join(', ')} ${usedBy.length === 1 ? 'uses' : 'use'} this template. Until you choose another one there, ${
          usedBy.length === 1 ? 'that form has' : 'those forms have'
        } no template, and confirmation emails for ${usedBy.length === 1 ? 'it' : 'them'} are skipped.`
      : 'It will be removed for good. Emails already sent are not affected.';

  return (
    <>
      <motion.div
        className="fixed inset-0 z-40 bg-ieee-ink/50 backdrop-blur-sm"
        initial={{ opacity: 0 }}
        animate={{ opacity: 1 }}
        exit={{ opacity: 0 }}
        onClick={requestClose}
        aria-hidden="true"
      />
      <motion.div
        ref={panelRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        className="fixed inset-y-0 right-0 z-50 flex w-full max-w-6xl flex-col border-l border-black/5 bg-[#faf8f3] shadow-2xl"
        initial={{ x: '100%' }}
        animate={{ x: 0 }}
        exit={{ x: '100%' }}
        transition={{ type: 'spring', stiffness: 320, damping: 34 }}
      >
        <div className="flex items-center justify-between gap-3 border-b border-black/5 bg-white px-4 py-3 sm:px-5 sm:py-4">
          <div className="min-w-0">
            <h3
              id={titleId}
              ref={headingRef}
              tabIndex={-1}
              className="truncate font-display text-lg font-bold text-slate-900 focus:outline-none"
            >
              {saved ? `Edit “${saved.name}”` : 'New template'}
            </h3>
            <p className="truncate text-xs text-slate-500">
              {usedBy && usedBy.length > 0 ? `Used by ${usedBy.join(', ')}` : 'The preview uses a sample person and event.'}
            </p>
          </div>
          <button
            type="button"
            onClick={requestClose}
            className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full text-slate-400 transition hover:bg-black/5 hover:text-slate-700 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ieee-orange"
            aria-label="Close the editor"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="border-b border-black/5 bg-white px-4 py-2 lg:hidden">
          <div role="group" aria-label="Show" className="grid grid-cols-2 gap-1 rounded-xl bg-cream/70 p-1">
            {(
              [
                { value: 'write', label: 'Write', icon: PenLine },
                { value: 'preview', label: 'Preview', icon: Eye },
              ] as const
            ).map(({ value, label, icon: PaneIcon }) => (
              <button
                key={value}
                type="button"
                aria-pressed={pane === value}
                onClick={() => setPane(value)}
                className={`flex items-center justify-center gap-1.5 rounded-lg py-2 text-sm font-semibold transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ieee-orange ${
                  pane === value ? 'bg-white text-ieee-orange shadow-sm' : 'text-slate-500'
                }`}
              >
                <PaneIcon className="h-4 w-4" aria-hidden="true" /> {label}
              </button>
            ))}
          </div>
        </div>

        <div className="flex-1 overflow-y-auto">
          {/* grid-cols-1 (minmax(0, 1fr)) lets the column shrink to the screen; an implicit track
              would grow to the preview frame's fixed width and the phone scale-to-fit never applies. */}
          <div className="grid grid-cols-1 gap-6 p-4 sm:p-5 lg:grid-cols-2">
            <section className={`flex flex-col gap-4 ${pane === 'write' ? '' : 'hidden lg:flex'}`} aria-label="Write the template">
              <AdminField label="Template name" required hint="Only the committee sees this. For example: Hackathon ticket.">
                <input
                  ref={nameRef}
                  className={fieldClass}
                  value={draft.name}
                  maxLength={120}
                  autoComplete="off"
                  onChange={(event) => update({ name: event.target.value })}
                />
              </AdminField>

              <AdminField label="Used for" hint={KIND_HELP[draft.kind]}>
                <AdminSelect value={draft.kind} onChange={(event) => update({ kind: event.target.value as MailTemplateKind })}>
                  {KINDS.map((kind) => (
                    <option key={kind} value={kind}>
                      {KIND_LABEL[kind]}
                    </option>
                  ))}
                </AdminSelect>
              </AdminField>

              <AdminField label="Subject" required>
                <input
                  ref={subjectRef}
                  className={fieldClass}
                  value={draft.subject}
                  maxLength={200}
                  autoComplete="off"
                  placeholder="Your ticket for {{event}}"
                  onFocus={() => {
                    lastField.current = 'subject';
                    touched.current.subject = true;
                  }}
                  onChange={(event) => update({ subject: event.target.value })}
                />
              </AdminField>

              <fieldset className="flex flex-col gap-2">
                <legend className="text-sm font-semibold text-slate-700">Insert a placeholder</legend>
                <p className="text-xs text-slate-400">
                  Click one to add it where your cursor is, in the subject or the message. Each is replaced with that person’s
                  details when the email is sent.
                </p>
                <div className="flex flex-wrap gap-1.5">
                  {MAIL_PLACEHOLDERS.map((placeholder) => (
                    <button
                      key={placeholder.token}
                      type="button"
                      onClick={() => insert(placeholder)}
                      title={placeholder.token}
                      className="inline-flex items-center gap-1 rounded-lg border border-black/10 bg-white px-2.5 py-1.5 text-xs font-semibold text-slate-600 transition hover:border-ieee-orange/40 hover:text-ieee-orange focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ieee-orange"
                    >
                      {placeholder.needsTicket && (
                        <>
                          <Ticket className="h-3 w-3 text-ieee-orange" aria-hidden="true" />
                          <span className="sr-only">Needs a ticket: </span>
                        </>
                      )}
                      {placeholder.label}
                    </button>
                  ))}
                </div>
                <p className="flex items-start gap-1.5 text-xs text-slate-400">
                  <Ticket className="mt-0.5 h-3 w-3 shrink-0 text-ieee-orange" aria-hidden="true" />
                  <span>Filled in only when the form issues tickets. Otherwise they are left out, so the email still reads well.</span>
                </p>
              </fieldset>

              <AdminField label="Message" required>
                <textarea
                  ref={bodyRef}
                  className={`${fieldClass} min-h-72 resize-y font-mono text-[13px] leading-relaxed`}
                  value={draft.body}
                  spellCheck
                  aria-describedby={`${id}-syntax`}
                  onFocus={() => {
                    lastField.current = 'body';
                    touched.current.body = true;
                  }}
                  onChange={(event) => update({ body: event.target.value })}
                />
              </AdminField>

              {warnings.length > 0 && (
                <ul className="flex flex-col gap-1.5 rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-xs text-amber-800" aria-live="polite">
                  {warnings.map((warning) => (
                    <li key={warning} className="flex items-start gap-1.5">
                      <TriangleAlert className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                      <span>{warning}</span>
                    </li>
                  ))}
                </ul>
              )}

              <div id={`${id}-syntax`} className="rounded-xl border border-black/5 bg-white px-4 py-3">
                <p className="text-xs font-semibold text-slate-600">Formatting</p>
                <dl className="mt-2 grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-1.5 text-xs">
                  <dt className="font-mono text-slate-700">**bold**</dt>
                  <dd className="text-slate-500">
                    <strong className="text-slate-700">bold</strong>
                  </dd>
                  <dt className="font-mono text-slate-700">[text](https://…)</dt>
                  <dd className="text-slate-500">a link with that text</dd>
                  <dt className="font-mono text-slate-700">- item</dt>
                  <dd className="text-slate-500">a bulleted list, one item per line</dd>
                  <dt className="font-mono text-slate-700">blank line</dt>
                  <dd className="text-slate-500">starts a new paragraph</dd>
                  <dt className="font-mono text-slate-700">{'{{ticket_qr}}'}</dt>
                  <dd className="text-slate-500">the ticket box with its QR code; on a line of its own</dd>
                </dl>
              </div>
            </section>

            <section
              className={`flex flex-col gap-4 lg:sticky lg:top-5 lg:self-start ${pane === 'preview' ? '' : 'hidden lg:flex'}`}
              aria-label="Preview and test"
            >
              <MailPreview rendered={rendered} senderName={settings.senderName} />

              <div className="rounded-xl border border-black/5 bg-white p-4">
                <label htmlFor={`${id}-test`} className="text-sm font-semibold text-slate-700">
                  Send a test email
                </label>
                <p id={`${id}-test-help`} className="mt-0.5 text-xs text-slate-400">
                  {testBlocked ?? 'Sent with sample details to the address below only. Nobody who registered receives it.'}
                </p>
                <div className="mt-3 flex flex-col gap-2 sm:flex-row">
                  <input
                    id={`${id}-test`}
                    type="email"
                    inputMode="email"
                    autoComplete="email"
                    className={fieldClass}
                    placeholder="you@example.com"
                    value={testTo}
                    aria-describedby={`${id}-test-help`}
                    onChange={(event) => {
                      setTestTo(event.target.value);
                      setTestResult(null);
                    }}
                    onKeyDown={(event) => {
                      if (event.key === 'Enter') {
                        event.preventDefault();
                        void sendTest();
                      }
                    }}
                  />
                  <button
                    type="button"
                    onClick={() => void sendTest()}
                    disabled={Boolean(testBlocked) || testing}
                    className={secondaryButton}
                  >
                    {testing ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> : <Send className="h-4 w-4" aria-hidden="true" />}
                    {testing ? 'Sending…' : 'Send test'}
                  </button>
                </div>
                {testResult && (
                  <Banner tone={testResult.tone} className="mt-3">
                    {testResult.text}
                  </Banner>
                )}
              </div>
            </section>
          </div>
        </div>

        <div className="border-t border-black/5 bg-white px-4 py-3 sm:px-5 sm:py-4">
          {formError && (
            <Banner tone="error" className="mb-3">
              {formError}
            </Banner>
          )}
          {notice && !formError && (
            <Banner tone="success" className="mb-3">
              {notice}
            </Banner>
          )}
          <div className="flex flex-col-reverse gap-2 sm:flex-row sm:items-center sm:justify-between">
            <div className="flex items-center gap-3">
              {saved && (
                <button type="button" onClick={() => setConfirmDelete(true)} disabled={saving || deleting} className={`${dangerButton} w-full sm:w-auto`}>
                  <Trash2 className="h-4 w-4" aria-hidden="true" /> Delete
                </button>
              )}
              <span className="hidden text-xs text-slate-400 sm:inline" aria-live="polite">
                {dirty ? 'Unsaved changes' : saved ? 'All changes saved' : ''}
              </span>
            </div>
            <button type="button" onClick={() => void save()} disabled={saving || (!dirty && Boolean(saved))} className={primaryButton}>
              {saving && <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />}
              {saving ? 'Saving…' : saved ? 'Save changes' : 'Create template'}
            </button>
          </div>
        </div>
      </motion.div>

      <ConfirmModal
        open={confirmDelete}
        title={`Delete “${saved?.name ?? 'this template'}”?`}
        description={usedByText}
        confirmLabel={deleting ? 'Deleting…' : 'Delete template'}
        danger
        onCancel={() => {
          if (!deleting) setConfirmDelete(false);
        }}
        onConfirm={() => {
          if (!deleting) void remove();
        }}
      />

      <ConfirmModal
        open={confirmDiscard}
        title="Discard your changes?"
        description={saved ? 'The template keeps the version you last saved.' : 'This template has not been saved yet, so it will not be kept.'}
        confirmLabel="Discard"
        cancelLabel="Keep editing"
        danger
        onCancel={() => setConfirmDiscard(false)}
        onConfirm={() => {
          setConfirmDiscard(false);
          onClose();
        }}
      />

      <ConfirmModal
        open={blocker.state === 'blocked'}
        title="Leave without saving?"
        description={
          saved
            ? 'Your changes to this template are not saved. The template keeps the version you last saved.'
            : 'This template has not been saved yet, so it will not be kept.'
        }
        confirmLabel="Leave"
        cancelLabel="Keep editing"
        danger
        onCancel={() => blocker.reset?.()}
        onConfirm={() => blocker.proceed?.()}
      />
    </>
  );
}
