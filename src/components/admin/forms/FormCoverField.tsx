import { useEffect, useMemo, useRef, useState } from 'react';
import { ImageIcon, ImagePlus, Trash2 } from 'lucide-react';
import { assertCoverImage } from '@/services/formsService';

interface FormCoverFieldProps {
  /** The cover already saved on the form, if any. */
  imageUrl: string;
  /** A picture picked but not uploaded yet; it goes up when the form is saved. */
  selectedFile: File | null;
  onFileChange: (file: File | null) => void;
  /** Takes the cover off the form; the stored file is deleted after the next save. */
  onRemove: () => void;
  /**
   * Locked while the form saves: the save has already taken the poster it is uploading, so a
   * poster picked or removed meanwhile would be silently overwritten when the upload lands.
   */
  disabled?: boolean;
}

/**
 * The poster or cover shown at the top of a form. Picked here, uploaded on save -- the same
 * order the event editor uses, so cancelling the builder never leaves a stray file behind.
 *
 * Shown with object-contain at the poster's own shape: an event poster is usually portrait, and
 * cropping it to a banner would cut off the QR code and the date, which are the parts that matter.
 */
export default function FormCoverField({
  imageUrl,
  selectedFile,
  onFileChange,
  onRemove,
  disabled = false,
}: FormCoverFieldProps) {
  const inputRef = useRef<HTMLInputElement>(null);
  const [error, setError] = useState<string | null>(null);
  const previewUrl = useMemo(() => (selectedFile ? URL.createObjectURL(selectedFile) : ''), [selectedFile]);
  const shown = previewUrl || imageUrl;

  useEffect(() => {
    return () => {
      if (previewUrl) URL.revokeObjectURL(previewUrl);
    };
  }, [previewUrl]);

  const pick = (file: File | undefined) => {
    if (!file) return;
    try {
      assertCoverImage(file);
      setError(null);
      onFileChange(file);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'That file cannot be used as a poster.');
    }
  };

  const actionButton =
    'inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-semibold text-slate-600 transition hover:border-ieee-orange/50 hover:text-ieee-orange focus:outline-none focus-visible:ring-2 focus-visible:ring-ieee-orange disabled:cursor-not-allowed disabled:opacity-60';

  return (
    <div className="mt-4 rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
      <h2 className="flex items-center gap-2 font-mono text-xs font-semibold uppercase tracking-wide text-slate-500">
        <ImageIcon className="h-3.5 w-3.5 text-ieee-orange" aria-hidden="true" /> Poster (optional)
      </h2>
      <p className="mt-1 text-xs text-slate-500">
        Shown in full at the top of the form and on the list of open forms. PNG, JPG or WebP, up to 5 MB. Portrait
        posters are never cropped.
      </p>

      <div className="mt-4 flex flex-col gap-4 sm:flex-row sm:items-start">
        <button
          type="button"
          onClick={() => inputRef.current?.click()}
          disabled={disabled}
          className="group relative mx-auto flex aspect-[4/5] w-40 shrink-0 overflow-hidden rounded-xl border border-black/10 bg-ieee-ink transition hover:border-ieee-orange/60 focus:outline-none focus-visible:ring-2 focus-visible:ring-ieee-orange disabled:cursor-not-allowed disabled:opacity-80 sm:mx-0"
          aria-label={shown ? 'Replace the poster' : 'Upload a poster'}
        >
          {shown ? (
            <img src={shown} alt="Poster preview" className="h-full w-full object-contain" />
          ) : (
            <span className="flex h-full w-full flex-col items-center justify-center gap-1.5 border-2 border-dashed border-slate-300 bg-white text-slate-400 group-hover:border-ieee-orange/60 group-hover:text-ieee-orange">
              <ImagePlus className="h-5 w-5" aria-hidden="true" />
              <span className="text-[11px] font-medium">Upload poster</span>
            </span>
          )}
        </button>

        <div className="flex min-w-0 flex-1 flex-col gap-2">
          <div className="flex flex-wrap gap-2">
            <button type="button" onClick={() => inputRef.current?.click()} disabled={disabled} className={actionButton}>
              <ImagePlus className="h-3.5 w-3.5" aria-hidden="true" />
              {shown ? 'Replace poster' : 'Upload poster'}
            </button>
            {shown && (
              <button
                type="button"
                onClick={() => {
                  setError(null);
                  if (selectedFile) onFileChange(null);
                  else onRemove();
                }}
                disabled={disabled}
                className={`${actionButton} hover:border-rose-300 hover:text-rose-600`}
              >
                <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                {selectedFile && imageUrl ? 'Keep the saved poster' : 'Remove poster'}
              </button>
            )}
          </div>
          {selectedFile && (
            <p className="text-xs text-slate-500">
              <span className="font-semibold text-slate-700">{selectedFile.name}</span> is uploaded when you save the
              form.
            </p>
          )}
          {!selectedFile && imageUrl && (
            <p className="text-xs text-slate-500">Current poster.</p>
          )}
          {error && (
            <p role="alert" className="rounded-lg bg-rose-50 px-3 py-2 text-xs font-medium text-rose-700">
              {error}
            </p>
          )}
        </div>
      </div>

      <input
        ref={inputRef}
        type="file"
        accept="image/png,image/jpeg,image/webp"
        disabled={disabled}
        className="hidden"
        onChange={(event) => {
          pick(event.target.files?.[0]);
          // Cleared so picking the same file again after removing it still fires a change.
          event.target.value = '';
        }}
      />
    </div>
  );
}
