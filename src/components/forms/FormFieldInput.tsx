import { useEffect, useRef, useState } from 'react';
import { Paperclip, X, Loader2, FileCheck2, Upload, ImagePlus, Trash2, Replace } from 'lucide-react';
import type { FormField, FormAnswer } from '@/types';
import { formsService } from '@/services/formsService';
import { FORMAT_SPECS } from '@/utils/formFormats';

interface Props {
  field: FormField;
  value: FormAnswer | undefined;
  onChange: (value: FormAnswer) => void;
  error?: boolean;
  /** Needed to file an upload under the right form. */
  formId: string;
  /** The id the question's <label for> points at, for the controls a label can name directly. */
  inputId?: string;
  /** The question label's own id, for the controls a <label for> cannot name: option groups and upload pickers. */
  labelledBy?: string;
  /** Ids of the help text and the error message under the question, read out with the control. */
  describedBy?: string;
  /** Told when an upload starts and ends, so the page can hold Next and Submit until it lands. */
  onUploadingChange?: (uploading: boolean) => void;
}

/** The filename at the end of a stored attachment URL, for showing what is attached. */
const fileNameFromUrl = (url: string) => {
  try {
    const name = decodeURIComponent(new URL(url).pathname.split('/').pop() ?? '');
    // Uploads are stored as "<uuid>-<slug>.<ext>" (older ones as "<epoch>-<slug>.<ext>"); the
    // prefix is ours, there to keep names unguessable, and means nothing to the student.
    return (
      name.replace(/^(?:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|\d{10,})-/i, '') ||
      'Attached file'
    );
  } catch {
    return 'Attached file';
  }
};

/** What the browser can show as a preview while the real upload is still on its way. */
const PREVIEWABLE = ['image/png', 'image/jpeg', 'image/webp'];

const inputBase =
  'w-full rounded-xl border bg-white px-4 py-3 text-sm text-slate-800 outline-none transition placeholder:text-slate-400 focus:ring-2 focus:ring-ieee-orange/20';

/** The small secondary buttons next to an attached file: replace and remove. */
const smallButton =
  'inline-flex items-center gap-1.5 rounded-lg border border-black/10 bg-white px-3 py-2 text-xs font-semibold text-slate-700 transition hover:border-ieee-orange/40 hover:text-ieee-orange focus:outline-none focus-visible:ring-2 focus-visible:ring-ieee-orange disabled:cursor-not-allowed disabled:opacity-50';

const joinIds = (...ids: (string | false | null | undefined)[]) => ids.filter(Boolean).join(' ') || undefined;

export default function FormFieldInput({
  field,
  value,
  onChange,
  error,
  formId,
  inputId,
  labelledBy,
  describedBy,
  onUploadingChange,
}: Props) {
  const border = error ? 'border-rose-400' : 'border-black/10 focus:border-ieee-orange';
  const fileRef = useRef<HTMLInputElement>(null);
  /** Whichever button starts a pick right now: the empty picker, or "Replace" once attached. */
  const primaryRef = useRef<HTMLButtonElement>(null);
  const wasUploading = useRef(false);
  /**
   * The file being prepared and uploaded right now, with a local preview of it when it is a
   * picture. A phone photo can take several seconds to shrink and send on mobile data, and a
   * spinner alone over an empty box reads as "nothing happened" -- seeing their own photo already
   * in place tells the candidate the pick worked and only the upload is left.
   */
  const [pending, setPending] = useState<{ name: string; preview: string | null } | null>(null);
  const [uploadError, setUploadError] = useState<string | null>(null);
  const busy = pending !== null;

  // Each preview is a blob URL holding the whole original photo in memory until it is revoked.
  useEffect(() => {
    const preview = pending?.preview;
    return () => {
      if (preview) URL.revokeObjectURL(preview);
    };
  }, [pending]);

  /*
   * The controls change shape around an upload (picker -> progress -> attached), so the button the
   * keyboard was on is gone by the time the upload lands and focus drops to the top of the page.
   * It is put back on the field's main button -- but only when it actually fell, so somebody who
   * moved on to the next question while the photo was sending is not yanked back.
   */
  useEffect(() => {
    if (pending) {
      wasUploading.current = true;
      return;
    }
    if (!wasUploading.current) return;
    wasUploading.current = false;
    if (!document.activeElement || document.activeElement === document.body) primaryRef.current?.focus();
  }, [pending]);

  // The question's own sample text, falling back to the chosen format's example. An admin who
  // picks "Registration number" and writes no placeholder still gets "e.g. FA24-BCS-059" in the
  // box, which is the thing that actually stops people guessing at the shape.
  const spec = field.format && field.format !== 'none' ? FORMAT_SPECS[field.format] : null;
  const placeholder = field.placeholder || spec?.samplePlaceholder || undefined;

  const baseId = inputId ?? `field-${field.id}`;
  const hintId = `${baseId}-hint`;
  const uploadErrorId = `${baseId}-upload-error`;
  const statusId = `${baseId}-upload-status`;

  /** Shared by both attachment types: upload on choose, store the URL, report failure inline. */
  const uploadFile = async (file: File, imagesOnly: boolean) => {
    if (busy) return;
    const previous = typeof value === 'string' ? value : '';
    // A new pick is a fresh attempt; the last attempt's complaint no longer describes anything.
    setUploadError(null);
    setPending({ name: file.name, preview: PREVIEWABLE.includes(file.type) ? URL.createObjectURL(file) : null });
    onUploadingChange?.(true);
    try {
      onChange(await formsService.uploadAttachment(file, formId, imagesOnly));
    } catch (cause) {
      const message = cause instanceof Error ? cause.message : 'That file could not be uploaded.';
      if (previous) {
        // A failed REPLACEMENT keeps the earlier upload: that file really is stored and attached,
        // and throwing it away would punish the student for trying to improve their answer.
        setUploadError(`${message} Your earlier ${imagesOnly ? 'photo' : 'file'} is still attached.`);
      } else {
        // Left empty rather than half-set: a value here means "a file is attached", and an answer
        // that says so when the upload failed is exactly the lie this whole change is fixing.
        onChange('');
        setUploadError(message);
      }
    } finally {
      setPending(null);
      onUploadingChange?.(false);
    }
  };

  const removeFile = () => {
    onChange('');
    // Nothing is attached any more, so an error about the last attempt has nothing to refer to.
    setUploadError(null);
    // The Remove button goes with the attachment; the picker that takes its place gets the focus,
    // once it has rendered, so a keyboard user is not dropped back at the top of the page.
    requestAnimationFrame(() => primaryRef.current?.focus());
  };

  const pickFile = () => fileRef.current?.click();

  switch (field.type) {
    case 'long-text':
      return (
        <textarea
          id={inputId}
          rows={4}
          value={(value as string) ?? ''}
          onChange={(e) => onChange(e.target.value)}
          placeholder={placeholder}
          aria-invalid={error || undefined}
          aria-required={field.required || undefined}
          aria-describedby={describedBy}
          className={`${inputBase} ${border} min-h-28 resize-y`}
        />
      );

    case 'email':
    case 'number':
    case 'date':
    case 'short-text':
      return (
        <input
          id={inputId}
          /* A Number question with a format that is not a plain number (a CNIC with its dashes, a
             +92 phone number) is a text box: type="number" would hand back "" for the dashed
             value the format's own example asks for, and the answer would vanish on submit.
             inputMode still brings up the numeric keypad. */
          type={
            field.type === 'short-text' ||
            (field.type === 'number' && field.format && !['none', 'integer', 'decimal'].includes(field.format))
              ? 'text'
              : field.type
          }
          value={(value as string) ?? ''}
          onChange={(e) => onChange(e.target.value)}
          placeholder={placeholder}
          /* Drives the phone keyboard -- a registration-number or number field should not open
             a QWERTY pad. It is a hint, not a constraint; the format rule is the constraint. */
          inputMode={spec?.inputMode}
          aria-invalid={error || undefined}
          aria-required={field.required || undefined}
          aria-describedby={describedBy}
          className={`${inputBase} ${border}`}
        />
      );

    case 'dropdown':
      return (
        <select
          id={inputId}
          value={(value as string) ?? ''}
          onChange={(e) => onChange(e.target.value)}
          aria-invalid={error || undefined}
          aria-required={field.required || undefined}
          aria-describedby={describedBy}
          className={`${inputBase} ${border}`}
        >
          <option value="">{placeholder || 'Select…'}</option>
          {field.options?.map((o) => (
            <option key={o.id} value={o.label}>
              {o.label}
            </option>
          ))}
        </select>
      );

    case 'radio':
      return (
        <div
          role="radiogroup"
          aria-labelledby={labelledBy}
          aria-describedby={describedBy}
          aria-invalid={error || undefined}
          aria-required={field.required || undefined}
          className="flex flex-col gap-2"
        >
          {field.options?.map((o) => (
            <label
              key={o.id}
              className={`flex cursor-pointer items-center gap-3 rounded-xl border px-4 py-2.5 text-sm transition has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-ieee-orange/30 ${
                value === o.label ? 'border-ieee-orange bg-ieee-orange/5 text-slate-900' : 'border-black/10 text-slate-600 hover:border-ieee-orange/40'
              }`}
            >
              <input
                type="radio"
                name={field.id}
                checked={value === o.label}
                onChange={() => onChange(o.label)}
                className="accent-ieee-orange"
              />
              {o.label}
            </label>
          ))}
        </div>
      );

    case 'checkbox': {
      const arr = Array.isArray(value) ? value : [];
      const toggle = (label: string) =>
        onChange(arr.includes(label) ? arr.filter((v) => v !== label) : [...arr, label]);
      return (
        <div
          role="group"
          aria-labelledby={labelledBy}
          aria-describedby={describedBy}
          className="flex flex-col gap-2"
        >
          {field.options?.map((o) => (
            <label
              key={o.id}
              className={`flex cursor-pointer items-center gap-3 rounded-xl border px-4 py-2.5 text-sm transition has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-ieee-orange/30 ${
                arr.includes(o.label) ? 'border-ieee-orange bg-ieee-orange/5 text-slate-900' : 'border-black/10 text-slate-600 hover:border-ieee-orange/40'
              }`}
            >
              <input
                type="checkbox"
                checked={arr.includes(o.label)}
                onChange={() => toggle(o.label)}
                className="accent-ieee-orange"
              />
              {o.label}
            </label>
          ))}
        </div>
      );
    }

    case 'file': {
      /*
       * This used to be `onChange(f.name)` — the File was discarded on the very next line and
       * the button then displayed the filename, so it looked attached. Every document ever
       * "collected" through a form on this site was a filename and nothing behind it.
       */
      const url = (value as string) ?? '';
      const pickerDescribedBy = joinIds(hintId, uploadError && uploadErrorId, describedBy);
      return (
        <div role="group" aria-labelledby={labelledBy} aria-busy={busy || undefined}>
          {pending ? (
            <div className="flex w-full items-center gap-2 rounded-xl border-2 border-dashed border-ieee-orange/50 bg-ieee-orange/5 px-4 py-3 text-sm text-slate-700">
              <Loader2 className="h-4 w-4 shrink-0 animate-spin text-ieee-orange" aria-hidden="true" />
              <span className="min-w-0 flex-1 truncate">Uploading {pending.name}…</span>
            </div>
          ) : url ? (
            /* Attached: the name (opens the stored copy, so the student can check it is the right
               document) with its own Replace and Remove buttons. These used to be one button with
               a fake button nested inside it, which a keyboard could reach but not use properly. */
            <div
              className={`flex flex-wrap items-center gap-2 rounded-xl border bg-white px-3 py-2.5 sm:flex-nowrap ${
                error || uploadError ? 'border-rose-400' : 'border-black/10'
              }`}
            >
              <FileCheck2 className="ml-1 h-4 w-4 shrink-0 text-emerald-600" aria-hidden="true" />
              <a
                href={url}
                target="_blank"
                rel="noreferrer"
                className="min-w-0 flex-1 truncate rounded text-sm font-medium text-slate-800 underline-offset-2 hover:text-ieee-orange hover:underline focus:outline-none focus-visible:ring-2 focus-visible:ring-ieee-orange"
              >
                {fileNameFromUrl(url)}
                <span className="sr-only"> (opens in a new tab)</span>
              </a>
              <span className="flex shrink-0 gap-2">
                <button
                  ref={primaryRef}
                  type="button"
                  onClick={pickFile}
                  aria-describedby={pickerDescribedBy}
                  className={smallButton}
                >
                  <Replace className="h-3.5 w-3.5" aria-hidden="true" /> Replace file
                </button>
                <button type="button" onClick={removeFile} aria-label="Remove file" className={smallButton}>
                  <X className="h-3.5 w-3.5" aria-hidden="true" />
                </button>
              </span>
            </div>
          ) : (
            <button
              ref={primaryRef}
              type="button"
              onClick={pickFile}
              aria-describedby={pickerDescribedBy}
              className={`flex w-full items-center gap-2 rounded-xl border-2 border-dashed px-4 py-3 text-left text-sm text-slate-500 transition focus:outline-none focus-visible:ring-2 focus-visible:ring-ieee-orange/40 ${
                error || uploadError ? 'border-rose-400' : 'border-slate-300 hover:border-ieee-orange/60'
              }`}
            >
              <Paperclip className="h-4 w-4 shrink-0 text-slate-400" aria-hidden="true" />
              <span className="min-w-0 flex-1 truncate">{placeholder || 'Choose a file…'}</span>
            </button>
          )}
          <p id={hintId} className="mt-1.5 text-xs text-slate-400">
            PDF, PNG, JPG or WebP · up to 10 MB. Phone photos are fine — we shrink them.
          </p>
          <p id={statusId} role="status" className="sr-only">
            {pending ? `Uploading ${pending.name}` : ''}
          </p>
          {uploadError && (
            <p id={uploadErrorId} role="alert" className="mt-1 text-xs font-medium text-rose-600">
              {uploadError}
            </p>
          )}
          <input
            ref={fileRef}
            type="file"
            tabIndex={-1}
            aria-hidden="true"
            accept=".pdf,.png,.jpg,.jpeg,.webp,application/pdf,image/png,image/jpeg,image/webp"
            className="hidden"
            onChange={(e) => {
              const f = e.target.files?.[0];
              // Cleared immediately so re-picking the same file after a failure still fires.
              e.target.value = '';
              if (f) void uploadFile(f, false);
            }}
          />
        </div>
      );
    }

    case 'image': {
      /*
       * Answers now hold a hosted URL. Responses collected before this change hold a base64
       * data: URL instead; `<img src>` renders both, so an admin re-opening an old response
       * still sees the picture rather than a broken frame.
       */
      const url = (value as string) ?? '';
      const pickerDescribedBy = joinIds(hintId, uploadError && uploadErrorId, describedBy);
      // While a replacement is on its way the new pick is shown; the old photo is still the
      // answer until the upload lands, but it is no longer what the student is looking at.
      const shown = pending?.preview ?? (busy ? null : url);
      return (
        <div role="group" aria-labelledby={labelledBy} aria-busy={busy || undefined}>
          {shown ? (
            <div className="flex flex-col items-start gap-3 sm:flex-row sm:items-end">
              <div className="relative max-w-full">
                <img
                  src={shown}
                  alt={busy ? 'The photo you picked, uploading' : 'Your uploaded photo'}
                  className={`h-40 max-w-full rounded-xl border object-cover transition ${
                    error || uploadError ? 'border-rose-400' : 'border-black/10'
                  } ${busy ? 'opacity-60' : ''}`}
                />
                {busy && (
                  <span className="absolute inset-0 flex items-center justify-center">
                    <span className="flex items-center gap-2 rounded-full bg-ieee-ink/75 px-3 py-1.5 text-xs font-semibold text-white backdrop-blur">
                      <Loader2 className="h-3.5 w-3.5 animate-spin text-ieee-orange" aria-hidden="true" /> Uploading…
                    </span>
                  </span>
                )}
              </div>
              {!busy && (
                <div className="flex flex-wrap gap-2">
                  <button
                    ref={primaryRef}
                    type="button"
                    onClick={pickFile}
                    aria-describedby={pickerDescribedBy}
                    className={smallButton}
                  >
                    <ImagePlus className="h-3.5 w-3.5" aria-hidden="true" /> Replace photo
                  </button>
                  <button type="button" onClick={removeFile} aria-label="Remove photo" className={smallButton}>
                    <Trash2 className="h-3.5 w-3.5" aria-hidden="true" /> Remove
                  </button>
                </div>
              )}
            </div>
          ) : (
            <button
              ref={primaryRef}
              type="button"
              disabled={busy}
              onClick={pickFile}
              aria-describedby={pickerDescribedBy}
              className={`flex w-full items-center justify-center gap-2 rounded-xl border-2 border-dashed px-4 py-6 text-sm text-slate-500 transition focus:outline-none focus-visible:ring-2 focus-visible:ring-ieee-orange/40 disabled:cursor-wait ${
                busy
                  ? 'border-ieee-orange/50 bg-ieee-orange/5 text-slate-700'
                  : error || uploadError
                    ? 'border-rose-400'
                    : 'border-slate-300 hover:border-ieee-orange/60'
              }`}
            >
              {busy ? (
                <>
                  <Loader2 className="h-4 w-4 animate-spin text-ieee-orange" aria-hidden="true" /> Preparing and
                  uploading your photo…
                </>
              ) : (
                <>
                  <Upload className="h-4 w-4" aria-hidden="true" /> {placeholder || 'Upload an image'}
                </>
              )}
            </button>
          )}
          <p id={hintId} className="mt-1.5 text-xs text-slate-400">
            PNG, JPG or WebP · up to 10 MB. Phone photos are fine — we shrink them.
          </p>
          <p id={statusId} role="status" className="sr-only">
            {busy ? 'Preparing and uploading your photo' : ''}
          </p>
          {uploadError && (
            <p id={uploadErrorId} role="alert" className="mt-1 text-xs font-medium text-rose-600">
              {uploadError}
            </p>
          )}
          <input
            ref={fileRef}
            type="file"
            tabIndex={-1}
            aria-hidden="true"
            /*
             * The bucket's allowlist, not `image/*`. `image/*` offered HEIC, SVG and GIF, which
             * the old canvas path silently re-encoded to JPEG and which the bucket rejects with
             * a 415 -- so the picker has to agree with what will actually be accepted.
             */
            accept=".png,.jpg,.jpeg,.webp,image/png,image/jpeg,image/webp"
            className="hidden"
            onChange={(e) => {
              const f = e.target.files?.[0];
              e.target.value = '';
              if (f) void uploadFile(f, true);
            }}
          />
        </div>
      );
    }

    default:
      return null;
  }
}
