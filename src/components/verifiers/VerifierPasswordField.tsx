import { useId, useState } from 'react';
import { WandSparkles } from 'lucide-react';
import RevealToggle from '@/components/ui/RevealToggle';
import CopyButton from '@/components/verifiers/CopyButton';
import { generateVerifierPassword } from '@/services/verifierService';
import { PASSWORD_MIN, passwordProblem } from '@/components/verifiers/verifierFormat';

const quietButton =
  'inline-flex items-center gap-1.5 rounded-lg border border-black/5 bg-white px-2.5 py-1.5 text-xs font-semibold text-slate-600 transition hover:border-ieee-orange/40 hover:text-ieee-orange focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ieee-orange/40';

/**
 * The password box for a verifier account: type one, or generate one.
 *
 * Generating is the expected path -- the password is read off a screen and typed on a phone at
 * the door, so the generator avoids look-alike characters -- and a generated password is shown
 * straight away, since the whole point of it is that somebody reads it.
 *
 * autoComplete="new-password" is not decoration. Without it the browser offers to fill this box
 * with the manager's own saved portal password, and one tap would hand that to the security team.
 */
export default function VerifierPasswordField({
  value,
  onChange,
  label = 'Password',
  initiallyShown = false,
}: {
  value: string;
  onChange: (value: string) => void;
  label?: string;
  initiallyShown?: boolean;
}) {
  const id = useId();
  const hintId = `${id}-hint`;
  const [shown, setShown] = useState(initiallyShown);
  const problem = value ? passwordProblem(value) : null;

  return (
    <div className="flex flex-col gap-1.5">
      <label htmlFor={id} className="text-sm font-semibold text-slate-700">
        {label}
        <span className="ml-0.5 text-ieee-orange">*</span>
      </label>
      <div
        className={`flex items-center gap-2 rounded-xl border bg-white px-3.5 py-2 transition focus-within:ring-2 ${
          problem
            ? 'border-rose-300 focus-within:border-rose-400 focus-within:ring-rose-200'
            : 'border-black/10 focus-within:border-ieee-orange focus-within:ring-ieee-orange/20'
        }`}
      >
        <input
          id={id}
          type={shown ? 'text' : 'password'}
          value={value}
          onChange={(e) => onChange(e.target.value)}
          autoComplete="new-password"
          autoCapitalize="none"
          autoCorrect="off"
          spellCheck={false}
          // No maxLength: it would cut a pasted password short without a word, and the manager
          // would hand over the longer one they copied. Too long is said in the hint instead.
          required
          aria-invalid={Boolean(problem)}
          aria-describedby={hintId}
          placeholder={`At least ${PASSWORD_MIN} characters`}
          className="w-full min-w-0 bg-transparent py-0.5 font-mono text-sm tracking-wide text-slate-800 outline-none placeholder:font-sans placeholder:tracking-normal placeholder:text-slate-400"
        />
        <RevealToggle shown={shown} onToggle={() => setShown((on) => !on)} />
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <button
          type="button"
          className={quietButton}
          onClick={() => {
            onChange(generateVerifierPassword());
            setShown(true);
          }}
        >
          <WandSparkles className="h-3.5 w-3.5" aria-hidden="true" />
          {value ? 'Generate another' : 'Generate a password'}
        </button>
        <CopyButton text={value} what="the password" label="Copy password" disabled={Boolean(problem) || !value} />
      </div>
      <p id={hintId} aria-live="polite" className={`text-xs ${problem ? 'text-rose-600' : 'text-slate-400'}`}>
        {problem ??
          (value
            ? 'Long enough. Send it privately, never in a group chat.'
            : `At least ${PASSWORD_MIN} characters. Generating one is quickest.`)}
      </p>
    </div>
  );
}
