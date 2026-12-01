import { useState, type FormEvent, type RefObject } from 'react';
import { CircleAlert, Keyboard } from 'lucide-react';
import { isTicketCode, normalizeTicketCode } from '@/config/site';
import { gateCard, gatePrimaryButton } from './gateUi';

/**
 * The fallback for a QR that will not scan: a cracked screen, brightness turned right down, a
 * printout folded through the code. The twelve characters are printed under every QR for exactly
 * this. It is also what a USB or Bluetooth barcode reader types into, ending with Enter, so a
 * desk with a handheld reader works through the same box.
 *
 * Input is forgiving the same way the database is: lower case, spaces or dashes in any place, an O
 * for a zero, or the whole ticket link pasted in all come out as the same code.
 */
export default function GateManualEntry({
  busy,
  inputRef,
  onSubmit,
}: {
  busy: boolean;
  inputRef: RefObject<HTMLInputElement | null>;
  onSubmit: (code: string) => void;
}) {
  const [value, setValue] = useState('');
  const [error, setError] = useState<string | null>(null);

  const code = normalizeTicketCode(value);

  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (busy) return;
    if (!value.trim()) {
      setError('Type the 12-character code printed under the QR.');
      return;
    }
    if (!isTicketCode(code)) {
      setError(
        code.length === 12
          ? 'That code has a character tickets never use. Check it against the ticket and try again.'
          : `A ticket code has 12 letters and numbers — this has ${code.length}.`
      );
      return;
    }
    setError(null);
    setValue('');
    onSubmit(code);
  };

  return (
    <section aria-labelledby="gate-manual-title" className={`${gateCard} p-4`}>
      <form onSubmit={submit} noValidate>
        <label id="gate-manual-title" htmlFor="gate-manual-code" className="flex items-center gap-2 text-sm font-semibold text-white">
          <Keyboard className="h-4 w-4 text-ieee-orange" aria-hidden="true" /> Type a ticket code
        </label>
        <p id="gate-manual-hint" className="mt-1 text-xs text-white/55">
          For a QR that will not scan — the code is printed under it.
        </p>
        <div className="mt-3 flex gap-2">
          <input
            ref={inputRef}
            id="gate-manual-code"
            type="text"
            value={value}
            onChange={(e) => {
              setValue(e.target.value);
              if (error) setError(null);
            }}
            placeholder="XXXX-XXXX-XXXX"
            autoComplete="off"
            autoCapitalize="characters"
            autoCorrect="off"
            spellCheck={false}
            enterKeyHint="go"
            aria-invalid={error ? true : undefined}
            aria-describedby={error ? 'gate-manual-hint gate-manual-error' : 'gate-manual-hint'}
            // 16px, or iOS zooms the page in on focus.
            className="min-h-12 w-full min-w-0 flex-1 rounded-xl border border-white/15 bg-black/30 px-4 font-mono text-base uppercase tracking-wider text-white outline-none transition placeholder:text-white/30 focus:border-ieee-orange focus:ring-2 focus:ring-ieee-orange/30"
          />
          <button type="submit" disabled={busy} className={`${gatePrimaryButton} shrink-0 px-5`}>
            Check
          </button>
        </div>
        {error ? (
          <p id="gate-manual-error" role="alert" className="mt-2 flex items-start gap-1.5 text-sm text-rose-300">
            <CircleAlert className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" /> {error}
          </p>
        ) : (
          value.trim() !== '' &&
          !value.includes('/') && (
            <p className="mt-2 font-mono text-xs text-white/45" aria-hidden="true">
              {code.length} of 12 characters
            </p>
          )
        )}
      </form>
    </section>
  );
}
