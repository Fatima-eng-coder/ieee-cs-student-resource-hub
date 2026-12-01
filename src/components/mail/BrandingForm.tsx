import { useId, useState } from 'react';
import { ImageOff, Loader2, Undo2 } from 'lucide-react';
import { AdminField, AdminInput, AdminTextarea } from '@/components/admin/AdminField';
import { brandingFrom, mailService } from '@/services/mailService';
import type { MailSettings } from '@/types';
import { Banner } from './MailBits';
import { cardClass, fieldClass, formatDateTime, isEmailAddress, isHexColour, primaryButton, secondaryButton } from './mailUi';

type BrandingDraft = Omit<MailSettings, 'updatedAt'>;

const toDraft = (settings: MailSettings): BrandingDraft => ({
  senderName: settings.senderName,
  replyTo: settings.replyTo,
  logoUrl: settings.logoUrl,
  accentColor: settings.accentColor,
  footerText: settings.footerText,
});

const sameDraft = (a: BrandingDraft, b: BrandingDraft) =>
  a.senderName === b.senderName &&
  a.replyTo === b.replyTo &&
  a.logoUrl === b.logoUrl &&
  a.accentColor.toLowerCase() === b.accentColor.toLowerCase() &&
  a.footerText === b.footerText;

interface BrandingFormProps {
  settings: MailSettings;
  onSaved: (settings: MailSettings) => void;
}

/**
 * The society's look in every email: who it is from, where replies go, the logo, the colour and
 * the footer. One set for every template, so a confirmation and a ticket from the same event
 * never arrive looking like they came from two different societies.
 */
export default function BrandingForm({ settings, onSaved }: BrandingFormProps) {
  const id = useId();
  const [draft, setDraft] = useState<BrandingDraft>(() => toDraft(settings));
  /**
   * The hex box as typed, kept apart from the draft: "#ff6" on its way to "#ff6c0c" is not a
   * colour yet, and feeding it to the colour picker would snap the box back under the admin's
   * fingers. The draft only takes the colour once it is a whole one.
   */
  const [hexText, setHexText] = useState(settings.accentColor);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const saved = toDraft(settings);
  const dirty = !sameDraft(draft, saved) || hexText.trim().toLowerCase() !== draft.accentColor.toLowerCase();
  const hexValid = isHexColour(hexText);
  const replyValid = draft.replyTo.trim() === '' || isEmailAddress(draft.replyTo);
  const logoValid = draft.logoUrl.trim() === '' || /^https:\/\/\S+$/i.test(draft.logoUrl.trim());

  const update = (patch: Partial<BrandingDraft>) => {
    setDraft((current) => ({ ...current, ...patch }));
    setNotice(null);
  };

  const reset = () => {
    setDraft(saved);
    setHexText(saved.accentColor);
    setError(null);
    setNotice(null);
  };

  const save = async () => {
    if (!draft.senderName.trim()) return setError('Please give a sender name. It is who the email says it is from.');
    if (!replyValid) return setError('The reply-to address does not look like an email address.');
    if (!logoValid) {
      return setError('The logo needs to be a full web address starting with https://. Email apps do not show pictures from anywhere else.');
    }
    if (!hexValid) return setError('The accent colour must be a hex colour such as #ff6c0c.');

    setSaving(true);
    setError(null);
    setNotice(null);
    try {
      const next = await mailService.saveSettings({ ...draft, accentColor: hexText.trim() });
      setDraft(toDraft(next));
      setHexText(next.accentColor);
      onSaved(next);
      setNotice('Branding saved. Every email sent from now on uses it.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'The branding could not be saved. Please try again.');
    } finally {
      setSaving(false);
    }
  };

  // The preview reads the draft through the same function the emails do, so an empty logo shows
  // the site logo here exactly as it will in the inbox.
  const branding = brandingFrom({ ...draft, accentColor: hexValid ? hexText.trim() : draft.accentColor, updatedAt: '' });

  return (
    <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_340px]">
      <form
        className={`${cardClass} flex flex-col gap-5 p-4 sm:p-6`}
        onSubmit={(event) => {
          event.preventDefault();
          void save();
        }}
        noValidate
      >
        <div>
          <h2 className="font-display text-base font-bold text-slate-900">Branding</h2>
          <p className="mt-1 text-sm text-slate-500">
            Used by every template. Changes apply to emails sent after you save, and to the previews straight away.
          </p>
        </div>

        <AdminField label="Sender name" required hint="Shown as who the email is from, for example IEEE CS CUI.">
          <AdminInput
            value={draft.senderName}
            maxLength={80}
            autoComplete="off"
            aria-invalid={!draft.senderName.trim()}
            onChange={(event) => update({ senderName: event.target.value })}
          />
        </AdminField>

        <AdminField label="Reply-to address" hint="Where replies go. Use an inbox somebody on the committee actually reads.">
          <AdminInput
            type="email"
            inputMode="email"
            autoComplete="off"
            placeholder="ieeecs@example.com"
            value={draft.replyTo}
            aria-invalid={!replyValid}
            onChange={(event) => update({ replyTo: event.target.value })}
          />
        </AdminField>
        {!replyValid && (
          <p className="-mt-3 text-xs font-medium text-rose-600">That does not look like an email address yet.</p>
        )}

        <AdminField
          label="Logo address"
          hint="Optional. A public image link starting with https://. Leave it empty to use the site logo. A PNG with a white or transparent background looks best."
        >
          <AdminInput
            type="url"
            inputMode="url"
            autoComplete="off"
            placeholder="https://…/logo.png"
            value={draft.logoUrl}
            aria-invalid={!logoValid}
            onChange={(event) => update({ logoUrl: event.target.value })}
          />
        </AdminField>
        {!logoValid && (
          <p className="-mt-3 text-xs font-medium text-rose-600">
            Use a full web address that starts with https://. Pictures stored on a computer or pasted in will not show in email.
          </p>
        )}

        <fieldset className="flex flex-col gap-1.5">
          <legend className="text-sm font-semibold text-slate-700">Accent colour</legend>
          <div className="mt-1.5 flex items-center gap-3">
            <input
              type="color"
              aria-label="Pick the accent colour"
              value={hexValid ? hexText.trim().toLowerCase() : draft.accentColor.toLowerCase()}
              onChange={(event) => {
                setHexText(event.target.value);
                update({ accentColor: event.target.value });
              }}
              className="h-11 w-14 shrink-0 cursor-pointer rounded-xl border border-black/10 bg-white p-1 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ieee-orange"
            />
            <label className="flex min-w-0 flex-1 flex-col gap-1">
              <span className="sr-only">Accent colour as a hex code</span>
              <input
                className={`${fieldClass} max-w-40 font-mono`}
                value={hexText}
                maxLength={7}
                spellCheck={false}
                autoComplete="off"
                aria-invalid={!hexValid}
                aria-describedby={`${id}-hex-help`}
                onChange={(event) => {
                  const typed = event.target.value.startsWith('#') ? event.target.value : `#${event.target.value.replace(/#/g, '')}`;
                  setHexText(typed);
                  setNotice(null);
                  if (isHexColour(typed)) setDraft((current) => ({ ...current, accentColor: typed.toLowerCase() }));
                }}
              />
            </label>
          </div>
          <span id={`${id}-hex-help`} className={`text-xs ${hexValid ? 'text-slate-400' : 'font-medium text-rose-600'}`}>
            {hexValid
              ? 'The bar across the top of each email, and the colour of links.'
              : 'Six hex digits after #, for example #ff6c0c.'}
          </span>
        </fieldset>

        <AdminField label="Footer" hint="A line or two at the bottom of every email, such as the society's full name. The site address is added after it.">
          <AdminTextarea
            value={draft.footerText}
            maxLength={500}
            placeholder="IEEE Computer Society, COMSATS University Islamabad"
            onChange={(event) => update({ footerText: event.target.value })}
          />
        </AdminField>

        {error && <Banner tone="error">{error}</Banner>}
        {notice && <Banner tone="success">{notice}</Banner>}

        <div className="flex flex-col-reverse gap-2 border-t border-black/5 pt-4 sm:flex-row sm:items-center sm:justify-between">
          <p className="text-xs text-slate-400">
            {settings.updatedAt ? `Last saved ${formatDateTime(settings.updatedAt)}` : 'Not changed from the defaults yet.'}
          </p>
          <div className="flex flex-col gap-2 sm:flex-row">
            {dirty && (
              <button type="button" onClick={reset} disabled={saving} className={secondaryButton}>
                <Undo2 className="h-4 w-4" aria-hidden="true" /> Undo changes
              </button>
            )}
            <button type="submit" disabled={saving || !dirty} className={primaryButton}>
              {saving && <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />}
              {saving ? 'Saving…' : 'Save branding'}
            </button>
          </div>
        </div>
      </form>

      <aside className="flex flex-col gap-3 lg:sticky lg:top-20 lg:self-start" aria-label="Branding preview">
        <p className="font-mono text-[11px] font-semibold uppercase tracking-wide text-slate-500">How it looks</p>
        <div className="overflow-hidden rounded-2xl border border-[#ece7dd] bg-white shadow-sm">
          <div className="h-1.5" style={{ background: branding.accentColor }} />
          <div className="flex items-center gap-3 px-5 pb-2 pt-5">
            <LogoPreview key={branding.logoUrl} src={branding.logoUrl} />
            <span className="min-w-0 truncate text-[15px] font-bold text-slate-900">{branding.senderName || 'Sender name'}</span>
          </div>
          <div className="space-y-2 px-5 py-3 text-sm text-slate-700">
            <p>Hi Ayesha,</p>
            <p>
              Thank you for registering. Here is{' '}
              <span className="font-semibold underline" style={{ color: branding.accentColor }}>
                a link
              </span>{' '}
              in your colour.
            </p>
          </div>
          <div className="border-t border-[#f1ede4] px-5 py-4 text-xs leading-relaxed text-slate-500">
            {draft.footerText.trim() && <p className="whitespace-pre-line">{draft.footerText.trim()}</p>}
            <p className="underline">{branding.siteUrl.replace(/^https?:\/\//, '')}</p>
          </div>
        </div>
        {draft.replyTo.trim() && replyValid && (
          <p className="text-xs text-slate-500">
            Replies go to <span className="font-semibold text-slate-700">{draft.replyTo.trim().toLowerCase()}</span>.
          </p>
        )}
      </aside>
    </div>
  );
}

/**
 * Keyed by its address, so a new address starts with a clean slate instead of inheriting the
 * last one's "could not load". A logo that fails here will fail in every inbox too, which is
 * exactly when the admin needs to hear about it.
 */
function LogoPreview({ src }: { src: string }) {
  const [broken, setBroken] = useState(false);
  if (broken) {
    return (
      <span
        className="flex h-11 shrink-0 items-center gap-1.5 rounded-lg border border-dashed border-rose-300 bg-rose-50 px-2 text-[11px] font-semibold text-rose-600"
        role="img"
        aria-label="The logo could not be loaded from that address"
      >
        <ImageOff className="h-4 w-4" aria-hidden="true" /> Logo not found
      </span>
    );
  }
  return <img src={src} alt="Logo preview" className="h-11 w-auto max-w-[140px] shrink-0 object-contain" onError={() => setBroken(true)} />;
}
