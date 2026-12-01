import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { AlertTriangle, AtSign, Copy, Download, ExternalLink, Image as ImageIcon, Loader2, Mail, Send, Type } from 'lucide-react';
import AdminEditDrawer from '@/components/admin/AdminEditDrawer';
import { AdminField, AdminSelect } from '@/components/admin/AdminField';
import { formatTicketCode, ticketUrl } from '@/config/site';
import { mailService, renderForTicket, type RenderedMail } from '@/services/mailService';
import { copyImageToClipboard, copyRichText, copyText, downloadBlob, ticketQrBlob, ticketQrDataUrl } from '@/utils/qr';
import type { MailConnection, MailLogEntry, MailSettings, MailTemplate, Ticket } from '@/types';
import { DEFAULT_TEMPLATES, usesAnswerPlaceholders } from '../../../../supabase/functions/_shared/mailTemplate';
import { MailStatePill } from './TicketPills';
import { actionBtn, pickTemplateId, primaryBtn, toolBtn } from './ticketAdmin';

/**
 * One ticket, ready to hand over: its QR, its code and link, and the message that goes with it.
 *
 * This is how tickets reach people when no email provider is connected -- and it has to work with
 * nothing set up at all, which is why there is a built-in starter message when the committee has
 * not written any templates yet. The message is copied as rich text (so Gmail or Outlook keep its
 * formatting) WITHOUT the QR: a pasted message cannot carry an image that only exists on this
 * screen, so the QR is copied, or downloaded, as an image of its own.
 *
 * Whatever is about to be copied is rendered as soon as the drawer opens, not when the button is
 * pressed. Safari only lets a page write to the clipboard during the click itself; work awaited
 * first -- drawing the QR, rendering the template -- uses that moment up, and the copy is refused.
 */

const BUILT_IN = 'built-in';
const builtInTemplate = DEFAULT_TEMPLATES.find((template) => template.kind === 'ticket') ?? DEFAULT_TEMPLATES[0];

type Notice = { tone: 'ok' | 'warn' | 'error'; text: string };

const NOTICE_TONE: Record<Notice['tone'], string> = {
  ok: 'border-emerald-200 bg-emerald-50 text-emerald-700',
  warn: 'border-amber-200 bg-amber-50 text-amber-800',
  error: 'border-rose-200 bg-rose-50 text-rose-700',
};

const BLOCKED = 'Your browser did not allow copying. Select the text and copy it by hand instead.';

interface ShareProps {
  ticket: Ticket;
  formId: string;
  formTitle: string;
  templates: MailTemplate[];
  preferredTemplateId: string | null | undefined;
  settings: MailSettings;
  connection: MailConnection | null;
  latestMail: MailLogEntry | undefined;
  onMailChanged: () => void;
}

function ShareContent({
  ticket,
  formId,
  formTitle,
  templates,
  preferredTemplateId,
  settings,
  connection,
  latestMail,
  onMailChanged,
}: ShareProps) {
  const [templateId, setTemplateId] = useState(() => pickTemplateId(templates, preferredTemplateId) ?? BUILT_IN);
  const savedTemplate = templates.find((template) => template.id === templateId) ?? null;
  const template = savedTemplate ?? builtInTemplate;
  const templateKey = savedTemplate?.id ?? BUILT_IN;

  const [qr, setQr] = useState<{ dataUrl: string; blob: Blob } | null>(null);
  const [qrFailed, setQrFailed] = useState(false);
  // Tagged with the template it was rendered from: until the newly chosen one is ready, nothing is
  // offered for copying, rather than the message that was on screen a moment ago.
  const [renderedAs, setRenderedAs] = useState<{ key: string; preview: RenderedMail; plain: RenderedMail } | null>(null);
  const rendered = renderedAs?.key === templateKey ? renderedAs : null;
  const [renderFailed, setRenderFailed] = useState(false);
  const [notice, setNotice] = useState<Notice | null>(null);
  const [imageCopyUnsupported, setImageCopyUnsupported] = useState(false);
  const [sending, setSending] = useState(false);
  const loggedRef = useRef(false);

  const code = ticket.code;
  const email = ticket.attendeeEmail.trim();
  const link = ticketUrl(code);

  useEffect(() => {
    let alive = true;
    Promise.all([ticketQrDataUrl(code, 480), ticketQrBlob(code)])
      .then(([dataUrl, blob]) => {
        if (alive) setQr({ dataUrl, blob });
      })
      .catch(() => {
        if (alive) setQrFailed(true);
      });
    return () => {
      alive = false;
    };
  }, [code]);

  const { attendeeName, attendeeEmail, responseId } = ticket;

  /*
   * A template that quotes the registration ({{answer:Label}}) needs its answers, the same ones
   * the emailed version is filled from. Read only when the template asks for them; until they
   * arrive (or if they cannot be read) those blanks stay empty rather than holding up the copy.
   */
  const wantsAnswers = !!responseId && usesAnswerPlaceholders(template);
  const [answers, setAnswers] = useState<{ responseId: string; values: Record<string, string> } | null>(null);
  useEffect(() => {
    if (!wantsAnswers || !responseId) return;
    let alive = true;
    mailService
      .answersForResponse(responseId)
      .then((values) => {
        if (alive) setAnswers({ responseId, values });
      })
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, [wantsAnswers, responseId]);
  const answerValues = wantsAnswers && answers?.responseId === responseId ? answers.values : undefined;

  useEffect(() => {
    let alive = true;
    const person = { code, attendeeName, attendeeEmail };
    Promise.all([
      renderForTicket(template, settings, person, formTitle, { withQr: true, answers: answerValues }),
      renderForTicket(template, settings, person, formTitle, { withQr: false, answers: answerValues }),
    ])
      .then(([preview, plain]) => {
        if (!alive) return;
        setRenderedAs({ key: templateKey, preview, plain });
        setRenderFailed(false);
      })
      .catch(() => {
        if (alive) setRenderFailed(true);
      });
    return () => {
      alive = false;
    };
  }, [template, templateKey, settings, code, attendeeName, attendeeEmail, formTitle, answerValues]);

  // Links in the preview open in a new tab instead of inside the little frame.
  const previewDoc = useMemo(
    () => rendered?.preview.html.replace('<head>', '<head><base target="_blank" />') ?? '',
    [rendered]
  );

  /**
   * Recorded once per opening, on the first copy or open, so the table shows this person was
   * looked after. Failing to record it is not worth interrupting the admin over: the message
   * itself was copied, which is what they came for.
   */
  const markHandled = () => {
    if (loggedRef.current) return;
    loggedRef.current = true;
    mailService
      .logCopied({
        formId: formId || null,
        ticketId: ticket.id,
        templateId: savedTemplate?.id ?? null,
        toEmail: email,
        toName: ticket.attendeeName,
        subject: rendered?.plain.subject ?? '',
      })
      .then(onMailChanged)
      .catch((err: unknown) => {
        loggedRef.current = false;
        console.warn('Could not record that a ticket was copied', err);
      });
  };

  const copyPlain = async (text: string, done: string) => {
    if (await copyText(text)) {
      setNotice({ tone: 'ok', text: done });
      markHandled();
    } else {
      setNotice({ tone: 'error', text: BLOCKED });
    }
  };

  const copyMessage = async () => {
    if (!rendered) return;
    if (await copyRichText(rendered.plain.html, rendered.plain.text)) {
      setNotice({
        tone: 'ok',
        text: 'Message copied. Paste it into your email, then press “Copy QR image” and paste the QR below it — the message does not carry the QR by itself.',
      });
      markHandled();
    } else {
      setNotice({ tone: 'error', text: BLOCKED });
    }
  };

  const copyQr = async () => {
    if (!qr) return;
    if (await copyImageToClipboard(qr.blob)) {
      setNotice({ tone: 'ok', text: 'QR image copied. Paste it into your email.' });
      markHandled();
    } else {
      setImageCopyUnsupported(true);
      setNotice({
        tone: 'warn',
        text: 'This browser cannot copy images. Press “Download QR” and attach the file to your email instead.',
      });
    }
  };

  const downloadQr = () => {
    if (!qr) return;
    downloadBlob(qr.blob, `ticket-${code}.png`);
    setNotice({ tone: 'ok', text: `QR saved as ticket-${code}.png. Attach it to your email.` });
  };

  const send = async () => {
    if (!savedTemplate) return;
    setSending(true);
    setNotice(null);
    try {
      const [result] = await mailService.sendTickets([ticket.id], savedTemplate.id);
      if (!result || result.status === 'sent') {
        setNotice({ tone: 'ok', text: `Ticket emailed to ${email}.` });
      } else if (result.status === 'skipped') {
        setNotice({ tone: 'warn', text: result.error || 'Nothing was sent for this ticket.' });
      } else {
        setNotice({ tone: 'error', text: result.error || 'The email could not be sent. Use the copy buttons instead.' });
      }
      onMailChanged();
    } catch (err) {
      setNotice({ tone: 'error', text: err instanceof Error ? err.message : 'The email could not be sent. Use the copy buttons instead.' });
    } finally {
      setSending(false);
    }
  };

  const gmailUrl = rendered
    ? `https://mail.google.com/mail/?view=cm&fs=1&to=${encodeURIComponent(email)}&su=${encodeURIComponent(
        rendered.plain.subject
      )}&body=${encodeURIComponent(rendered.plain.text)}`
    : null;

  const ticketTemplates = templates.filter((item) => item.kind === 'ticket');
  const otherTemplates = templates.filter((item) => item.kind !== 'ticket');
  const connected = !!connection?.configured;
  const canSend = connected && !!savedTemplate && !!email && ticket.status !== 'cancelled';

  return (
    <div className="flex flex-col gap-5">
      {ticket.status === 'cancelled' && (
        <div className="flex gap-2 rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-800">
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
          <span>This ticket is cancelled, so the gate will refuse its QR. Restore it before you send it to anyone.</span>
        </div>
      )}

      <section aria-label="Ticket" className="rounded-2xl border border-black/5 bg-white p-4 text-center">
        <div className="mx-auto flex h-44 w-44 items-center justify-center overflow-hidden rounded-xl border border-black/5 bg-white">
          {qr ? (
            <img src={qr.dataUrl} alt={`QR code for ticket ${formatTicketCode(code)}`} className="h-full w-full" />
          ) : qrFailed ? (
            <span className="px-3 text-xs text-rose-600">The QR could not be drawn. The code and link below still work.</span>
          ) : (
            <Loader2 className="h-5 w-5 animate-spin text-slate-400" aria-label="Drawing the QR" />
          )}
        </div>
        <p className="mt-3 font-mono text-lg font-bold tracking-[0.2em] text-slate-900">{formatTicketCode(code)}</p>
        <p className="text-sm text-slate-600">{ticket.attendeeName || 'No name given'}</p>
        <p className="mt-2 break-all text-xs text-slate-500">{link}</p>
        <div className="mt-3 flex flex-wrap justify-center gap-2">
          <button type="button" className={actionBtn} onClick={() => void copyPlain(formatTicketCode(code), 'Ticket code copied.')}>
            <Copy className="h-3.5 w-3.5" /> Copy code
          </button>
          <button type="button" className={actionBtn} onClick={() => void copyPlain(link, 'Ticket link copied.')}>
            <Copy className="h-3.5 w-3.5" /> Copy link
          </button>
          <a href={link} target="_blank" rel="noreferrer" className={actionBtn}>
            <ExternalLink className="h-3.5 w-3.5" /> Open ticket page
          </a>
        </div>
      </section>

      <section aria-labelledby="share-send-heading" className="flex flex-col gap-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h4 id="share-send-heading" className="font-display text-sm font-bold text-slate-900">
            Send it yourself
          </h4>
          {latestMail && (
            <span className="inline-flex items-center gap-1.5 text-[11px] text-slate-500">
              Last email: <MailStatePill entry={latestMail} />
            </span>
          )}
        </div>

        <div className="flex items-center justify-between gap-2 rounded-xl border border-black/5 bg-white px-3 py-2.5">
          <div className="min-w-0">
            <p className="font-mono text-[10px] uppercase tracking-wide text-slate-400">To</p>
            <p className={`truncate text-sm ${email ? 'text-slate-800' : 'italic text-slate-400'}`}>
              {email || 'No email address — add one with Edit details'}
            </p>
          </div>
          <button
            type="button"
            className={actionBtn}
            disabled={!email}
            onClick={() => void copyPlain(email, 'Email address copied.')}
          >
            <AtSign className="h-3.5 w-3.5" /> Copy address
          </button>
        </div>

        <AdminField
          label="Message"
          hint={templates.length === 0 ? 'No templates yet, so the built-in message is used. Write your own on the Email page.' : undefined}
        >
          <AdminSelect value={savedTemplate ? templateId : BUILT_IN} onChange={(e) => setTemplateId(e.target.value)}>
            {ticketTemplates.length > 0 && (
              <optgroup label="Ticket messages">
                {ticketTemplates.map((item) => (
                  <option key={item.id} value={item.id}>
                    {item.name}
                  </option>
                ))}
              </optgroup>
            )}
            {otherTemplates.length > 0 && (
              <optgroup label="Other templates">
                {otherTemplates.map((item) => (
                  <option key={item.id} value={item.id}>
                    {item.name}
                  </option>
                ))}
              </optgroup>
            )}
            <option value={BUILT_IN}>Built-in ticket message</option>
          </AdminSelect>
        </AdminField>

        <div aria-live="polite">
          {notice && <div className={`rounded-xl border px-4 py-3 text-sm font-medium ${NOTICE_TONE[notice.tone]}`}>{notice.text}</div>}
        </div>
        {renderFailed && (
          <div role="alert" className="rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-sm font-medium text-rose-700">
            This message could not be prepared. Try another template.
          </div>
        )}

        <div className="grid grid-cols-2 gap-2">
          <ShareButton
            icon={<Type className="h-4 w-4" />}
            disabled={!rendered}
            onClick={() => {
              if (rendered) void copyPlain(rendered.plain.subject, 'Subject copied.');
            }}
          >
            Copy subject
          </ShareButton>
          <ShareButton icon={<Copy className="h-4 w-4" />} disabled={!rendered} onClick={() => void copyMessage()}>
            Copy message
          </ShareButton>
          <ShareButton icon={<ImageIcon className="h-4 w-4" />} disabled={!qr} onClick={() => void copyQr()}>
            Copy QR image
          </ShareButton>
          <ShareButton
            icon={<Download className="h-4 w-4" />}
            disabled={!qr}
            onClick={downloadQr}
            highlight={imageCopyUnsupported}
          >
            Download QR
          </ShareButton>
          {gmailUrl && email ? (
            <a
              href={gmailUrl}
              target="_blank"
              rel="noopener noreferrer"
              onClick={() => {
                markHandled();
                setNotice({
                  tone: 'ok',
                  text: 'Gmail opened in a new tab with the message filled in. Paste or attach the QR there before you press Send.',
                });
              }}
              className={`${toolBtn} col-span-2`}
            >
              <Mail className="h-4 w-4" /> Open in Gmail
            </a>
          ) : (
            <ShareButton icon={<Mail className="h-4 w-4" />} disabled onClick={() => undefined} wide>
              Open in Gmail
            </ShareButton>
          )}
        </div>

        {connection === null ? (
          <p className="flex items-center gap-2 text-xs text-slate-400">
            <Loader2 className="h-3.5 w-3.5 animate-spin" /> Checking whether site email is connected…
          </p>
        ) : connected ? (
          <div className="flex flex-col gap-1.5">
            <button type="button" className={`${primaryBtn} w-full`} disabled={!canSend || sending} onClick={() => void send()}>
              {sending ? <Loader2 className="h-4 w-4 animate-spin" /> : <Send className="h-4 w-4" />}
              Send by email
            </button>
            {!canSend && (
              <p className="text-xs text-slate-500">
                {!email
                  ? 'Add an email address first.'
                  : ticket.status === 'cancelled'
                    ? 'Restore the ticket before sending it.'
                    : 'Pick one of your saved templates to send from the site.'}
              </p>
            )}
          </div>
        ) : (
          <p className="rounded-xl border border-black/5 bg-white px-4 py-3 text-xs text-slate-500">
            Site email is not connected, so use the buttons above to send this from your own inbox. Once a provider is connected on
            the{' '}
            <Link to="/portal/mail" className="font-semibold text-ieee-orange hover:underline">
              Email page
            </Link>
            , you can send it from here in one click.
          </p>
        )}
      </section>

      <section aria-labelledby="share-preview-heading" className="flex flex-col gap-2">
        <h4 id="share-preview-heading" className="font-display text-sm font-bold text-slate-900">
          Preview
        </h4>
        {rendered && <p className="text-xs text-slate-500">Subject: {rendered.plain.subject}</p>}
        {rendered ? (
          <iframe
            title="Preview of the email"
            srcDoc={previewDoc}
            sandbox="allow-popups allow-popups-to-escape-sandbox"
            className="h-[480px] w-full rounded-xl border border-black/10 bg-white"
          />
        ) : (
          <div className="flex h-40 items-center justify-center rounded-xl border border-black/5 bg-white">
            <Loader2 className="h-5 w-5 animate-spin text-slate-400" aria-label="Preparing the preview" />
          </div>
        )}
      </section>
    </div>
  );
}

function ShareButton({
  icon,
  children,
  onClick,
  disabled,
  highlight,
  wide,
}: {
  icon: ReactNode;
  children: ReactNode;
  onClick: () => void;
  disabled?: boolean;
  highlight?: boolean;
  wide?: boolean;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      className={`${toolBtn} ${wide ? 'col-span-2' : ''} ${highlight ? 'ring-2 ring-ieee-orange/50' : ''}`}
    >
      {icon}
      {children}
    </button>
  );
}

/** The share drawer for one ticket. Its contents start afresh for each ticket opened. */
export default function TicketShareDrawer({
  ticket,
  onClose,
  ...rest
}: Omit<ShareProps, 'ticket'> & { ticket: Ticket | null; onClose: () => void }) {
  return (
    <AdminEditDrawer
      open={!!ticket}
      title="Share ticket"
      subtitle={ticket ? `${ticket.attendeeName || 'No name given'} · ${formatTicketCode(ticket.code)}` : undefined}
      onClose={onClose}
    >
      {ticket && <ShareContent key={ticket.id} ticket={ticket} {...rest} />}
    </AdminEditDrawer>
  );
}
