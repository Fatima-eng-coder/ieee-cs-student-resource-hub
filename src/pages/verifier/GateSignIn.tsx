import { useState, type FormEvent } from 'react';
import { motion, useReducedMotion } from 'framer-motion';
import { CircleAlert, LoaderCircle, ScanLine } from 'lucide-react';
import type { GateSession } from '@/types';
import { gateService } from '@/services/verifierService';
import BrandLogo from '@/components/ui/BrandLogo';
import RevealToggle from '@/components/ui/RevealToggle';
import { primeGateSound } from './gateFeedback';

const fieldBox =
  'flex min-h-12 items-center gap-2 rounded-xl border border-black/10 bg-white px-4 transition focus-within:border-ieee-orange focus-within:ring-2 focus-within:ring-ieee-orange/25';

/*
 * 16px text in the boxes is not a style choice: iOS Safari zooms the whole page into any input
 * smaller than that, and a guard would then have to pinch back out before they could scan.
 */
const inputClass = 'w-full min-w-0 bg-transparent py-3 text-base text-slate-900 outline-none placeholder:text-slate-400';

/**
 * Sign-in for security staff. These are not site accounts: a manager creates the username and
 * password in the portal (Verifiers), so there is no sign-up, no email and no reset link here --
 * the way back from a forgotten password is the manager who handed it out.
 */
export default function GateSignIn({
  notice,
  onSignedIn,
}: {
  /** Shown above the form, e.g. after the session ran out mid-shift. */
  notice: string | null;
  onSignedIn: (session: GateSession) => void;
}) {
  const reduceMotion = useReducedMotion();
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    // The Sign in tap is the first touch on the page; waking the audio here means the very first
    // scan can already beep.
    primeGateSound();
    if (!username.trim() || !password) {
      setError('Enter the username and password a manager gave you.');
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const session = await gateService.login(username, password);
      onSignedIn(session);
    } catch (cause) {
      // The service already words these for people: wrong password, locked for a few minutes,
      // account switched off, or no connection.
      setError(cause instanceof Error && cause.message ? cause.message : 'Sign-in failed. Please try again.');
      setBusy(false);
    }
  };

  return (
    <div className="relative flex min-h-dvh items-center justify-center overflow-hidden bg-ieee-ink px-4 py-10">
      <div
        aria-hidden="true"
        className="pointer-events-none absolute -top-24 left-1/2 h-72 w-[46rem] -translate-x-1/2 rounded-full bg-ieee-orange/20 blur-[120px]"
      />

      <motion.main
        initial={reduceMotion ? false : { opacity: 0, y: 20 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ duration: 0.4, ease: 'easeOut' }}
        className="relative w-full max-w-sm"
      >
        <div className="flex flex-col items-center text-center">
          <BrandLogo className="h-14 w-14" />
          <h1 className="mt-4 font-display text-2xl font-bold text-white">Gate check-in</h1>
          <p className="mt-1 text-sm text-white/60">For the IEEE CS CUI security team</p>
        </div>

        <div className="mt-7 rounded-3xl border border-white/10 bg-white p-6 shadow-2xl">
          <form onSubmit={submit} noValidate className="flex flex-col gap-4">
            {notice && !error && (
              <p
                role="status"
                className="flex items-start gap-2 rounded-xl bg-amber-50 px-3 py-2.5 text-sm font-medium text-amber-800"
              >
                <CircleAlert className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" /> {notice}
              </p>
            )}

            <div>
              <label htmlFor="gate-username" className="mb-1.5 block text-sm font-semibold text-slate-700">
                Username
              </label>
              <div className={fieldBox}>
                <input
                  id="gate-username"
                  name="username"
                  type="text"
                  value={username}
                  onChange={(e) => setUsername(e.target.value)}
                  autoComplete="username"
                  autoCapitalize="none"
                  autoCorrect="off"
                  spellCheck={false}
                  enterKeyHint="next"
                  required
                  aria-invalid={error ? true : undefined}
                  aria-describedby={error ? 'gate-signin-error' : undefined}
                  className={inputClass}
                />
              </div>
            </div>

            <div>
              <label htmlFor="gate-password" className="mb-1.5 block text-sm font-semibold text-slate-700">
                Password
              </label>
              <div className={fieldBox}>
                <input
                  id="gate-password"
                  name="password"
                  type={showPassword ? 'text' : 'password'}
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  autoComplete="current-password"
                  autoCapitalize="none"
                  autoCorrect="off"
                  spellCheck={false}
                  enterKeyHint="go"
                  required
                  aria-invalid={error ? true : undefined}
                  aria-describedby={error ? 'gate-signin-error' : undefined}
                  className={inputClass}
                />
                <RevealToggle shown={showPassword} onToggle={() => setShowPassword((on) => !on)} />
              </div>
            </div>

            {error && (
              <p
                id="gate-signin-error"
                role="alert"
                className="flex items-start gap-2 rounded-xl bg-rose-50 px-3 py-2.5 text-sm font-medium text-rose-700"
              >
                <CircleAlert className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" /> {error}
              </p>
            )}

            <button
              type="submit"
              disabled={busy}
              className="mt-1 flex min-h-14 items-center justify-center gap-2 rounded-xl bg-ieee-orange px-5 py-3 text-base font-semibold text-white shadow-[0_10px_30px_rgba(255,108,12,0.32)] transition hover:bg-ieee-orange-dark focus:outline-none focus-visible:ring-2 focus-visible:ring-ieee-orange focus-visible:ring-offset-2 disabled:cursor-wait disabled:opacity-70"
            >
              {busy ? (
                <LoaderCircle className="h-5 w-5 animate-spin" aria-hidden="true" />
              ) : (
                <ScanLine className="h-5 w-5" aria-hidden="true" />
              )}
              {busy ? 'Signing in…' : 'Sign in'}
            </button>
          </form>
        </div>

        <p className="mt-5 text-center text-sm leading-relaxed text-white/55">
          Forgot your password or locked out? Ask the event manager — they can set a new one for you in the
          portal.
        </p>
      </motion.main>
    </div>
  );
}
