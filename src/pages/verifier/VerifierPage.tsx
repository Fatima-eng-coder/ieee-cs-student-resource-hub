import { useCallback, useEffect, useRef, useState } from 'react';
import { ArrowRightLeft, CalendarCheck, CircleAlert, LogOut, Volume2, VolumeX, WifiOff } from 'lucide-react';
import type { GateSession, TicketCounts } from '@/types';
import { GateSessionError, gateService } from '@/services/verifierService';
import { isTicketCode, normalizeTicketCode } from '@/config/site';
import BrandLogo from '@/components/ui/BrandLogo';
import ConfirmModal from '@/components/ui/ConfirmModal';
import GateSignIn from './GateSignIn';
import GateEventPicker from './GateEventPicker';
import GateCounts from './GateCounts';
import GateScanner from './GateScanner';
import GateManualEntry from './GateManualEntry';
import GateRecentScans from './GateRecentScans';
import GateResult from './GateResult';
import { isGateSoundOn, primeGateSound, setGateSoundOn, signalGate } from './gateFeedback';
import {
  VERDICT_SIGNAL,
  messageOf,
  outcomeFromAnswer,
  verdictForStatus,
  type GateOutcome,
  type GateSettableStatus,
  type RecentScan,
} from './gateOutcome';
import { gateFocus } from './gateUi';
import { useWakeLock } from './useWakeLock';

const SESSION_ENDED = 'Your session ended — please sign in again.';
const EVENT_KEY = 'ieeecscui:verifier-event';

/**
 * How long the same code is ignored after it was last seen. A QR held up to the camera is read
 * several times a second; without this, one person would be checked in, then shown as "already
 * checked in" a moment later while still standing there.
 */
const REPEAT_WINDOW_MS = 3000;
const STATS_EVERY_MS = 15_000;
const RECENT_LIMIT = 20;

function readStoredEvent(): string | null {
  try {
    return localStorage.getItem(EVENT_KEY);
  } catch {
    return null;
  }
}

function storeEvent(formId: string): void {
  try {
    localStorage.setItem(EVENT_KEY, formId);
  } catch {
    // Private window: the choice lasts until the tab is closed, which is a shift anyway.
  }
}

function useOnline(): boolean {
  const [online, setOnline] = useState(() => navigator.onLine);
  useEffect(() => {
    const update = () => setOnline(navigator.onLine);
    window.addEventListener('online', update);
    window.addEventListener('offline', update);
    return () => {
      window.removeEventListener('online', update);
      window.removeEventListener('offline', update);
    };
  }, []);
  return online;
}

/**
 * The security team's check-in page at /verifier.
 *
 * Standalone and dark because it lives in a guard's hand at an entrance for hours: no site
 * navigation to tap by mistake, nothing bright between scans, every control in thumb reach.
 *
 * The sign-in is a verifier account, not a site login (see verifierService). The session is
 * kept on the phone so a page reload or a dead battery mid-shift does not mean typing the
 * password again in front of a queue; every call re-checks it on the server, and the moment one
 * says the session is over -- expired, signed out from the portal, account switched off -- the
 * page drops back to the sign-in screen and says so.
 *
 * Every answer about a ticket comes from verifier_check_in(), one atomic call. Nothing is decided
 * on the phone, so two entrances scanning the same screenshot at the same moment admit it once.
 */
export default function VerifierPage() {
  const [session, setSession] = useState<GateSession | null>(() => gateService.stored());
  const [notice, setNotice] = useState<string | null>(null);
  const [connectionWarning, setConnectionWarning] = useState<string | null>(null);
  const online = useOnline();

  const [chosenFormId, setChosenFormId] = useState<string | null>(readStoredEvent);
  const [picking, setPicking] = useState(false);
  const [refreshingForms, setRefreshingForms] = useState(false);
  const [pickerError, setPickerError] = useState<string | null>(null);

  const [checking, setChecking] = useState(false);
  const [outcome, setOutcome] = useState<GateOutcome | null>(null);
  // Which card the correction belongs to: the guard may press Next before it settles, and its
  // spinner, sound and error must not land on the next person's card.
  const [correcting, setCorrecting] = useState<{ id: number; status: GateSettableStatus } | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [recent, setRecent] = useState<RecentScan[]>([]);
  const [stats, setStats] = useState<{ formId: string; counts: TicketCounts } | null>(null);
  const [statsStale, setStatsStale] = useState(false);

  const [confirmSignOut, setConfirmSignOut] = useState(false);
  const [soundOn, setSoundOn] = useState(isGateSoundOn);

  /*
   * Bumped whenever the signed-in state is torn down. Every async handler notes it before its
   * request and drops the answer if it has moved on, so a check-in that lands after the guard
   * signed out (or after the session ended) cannot pop a result over the sign-in screen.
   */
  const generationRef = useRef(0);
  // Refs alongside state for the two things the scan callback must read synchronously: the
  // camera can report several frames before React has re-rendered with the pause.
  const busyRef = useRef(false);
  const outcomeRef = useRef<GateOutcome | null>(null);
  /** Ticket code -> when it was last seen, for the repeat window. */
  const seenRef = useRef(new Map<string, number>());
  const nextIdRef = useRef(0);
  const manualInputRef = useRef<HTMLInputElement>(null);

  const forms = session?.forms ?? [];
  const chosenForm = forms.find((form) => form.id === chosenFormId) ?? (forms.length === 1 ? forms[0] : null);
  const activeForm = picking ? null : chosenForm;
  const activeFormId = activeForm?.id ?? null;
  const activeFormIdRef = useRef<string | null>(activeFormId);
  useEffect(() => {
    activeFormIdRef.current = activeFormId;
  }, [activeFormId]);

  useWakeLock(Boolean(session && activeForm));

  // The tab title is what shows in the phone's tab switcher, which is how the page is found again
  // after the guard answers a call.
  useEffect(() => {
    const previous = document.title;
    document.title = 'Gate check-in';
    return () => {
      document.title = previous;
    };
  }, []);

  // Browsers only let a page make sound after a touch, and iOS takes that permission away again
  // whenever the phone locks; waking the audio on every touch keeps the beeps working all shift.
  useEffect(() => {
    const prime = () => primeGateSound();
    document.addEventListener('pointerdown', prime, { passive: true });
    document.addEventListener('keydown', prime);
    return () => {
      document.removeEventListener('pointerdown', prime);
      document.removeEventListener('keydown', prime);
    };
  }, []);

  const showOutcome = useCallback((next: GateOutcome | null) => {
    outcomeRef.current = next;
    setOutcome(next);
  }, []);

  const endSession = useCallback(
    (message: string | null) => {
      generationRef.current += 1;
      busyRef.current = false;
      seenRef.current.clear();
      showOutcome(null);
      setSession(null);
      setChecking(false);
      setCorrecting(null);
      setActionError(null);
      setRecent([]);
      setStats(null);
      setStatsStale(false);
      setPicking(false);
      setPickerError(null);
      setRefreshingForms(false);
      setConfirmSignOut(false);
      setConnectionWarning(null);
      setNotice(message);
    },
    [showOutcome]
  );

  /** The server said the session is over. Forget the token here too, then back to sign-in. */
  const sessionLost = useCallback(() => {
    void gateService.logout(null);
    endSession(SESSION_ENDED);
  }, [endSession]);

  /*
   * A saved session is shown straight away -- a guard reopening the page at the gate should be
   * scanning in a second, not waiting on a round trip -- and confirmed with the server alongside.
   * That also brings the event list up to date if a manager changed it since sign-in.
   */
  useEffect(() => {
    const stored = gateService.stored();
    if (!stored) return;
    const generation = generationRef.current;
    gateService.refresh(stored).then(
      (refreshed) => {
        if (generation !== generationRef.current) return;
        setSession(refreshed);
        setConnectionWarning(null);
      },
      (cause: unknown) => {
        if (generation !== generationRef.current) return;
        if (cause instanceof GateSessionError) sessionLost();
        else setConnectionWarning('We could not confirm your sign-in. Check this phone has internet — every scan needs it.');
      }
    );
  }, [sessionLost]);

  const loadStats = useCallback(async () => {
    if (!session || !activeFormId) return;
    const generation = generationRef.current;
    const formId = activeFormId;
    try {
      const counts = await gateService.stats(session, formId);
      if (generation !== generationRef.current || activeFormIdRef.current !== formId) return;
      setStats({ formId, counts });
      setStatsStale(false);
    } catch (cause) {
      if (generation !== generationRef.current) return;
      if (cause instanceof GateSessionError) sessionLost();
      else setStatsStale(true);
    }
  }, [session, activeFormId, sessionLost]);

  // Counts every 15 seconds while the page is in view, and straight away on coming back to it.
  // Other gates are admitting people too, so this phone's own scans are not the whole picture.
  useEffect(() => {
    if (!session || !activeFormId) return;
    void loadStats();
    const timer = window.setInterval(() => {
      if (document.visibilityState === 'visible') void loadStats();
    }, STATS_EVERY_MS);
    const onVisibility = () => {
      if (document.visibilityState === 'visible') void loadStats();
    };
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, [session, activeFormId, loadStats]);

  const checkCode = useCallback(
    async (code: string, source: GateOutcome['source']) => {
      if (!session || !activeForm || busyRef.current || outcomeRef.current) return;
      busyRef.current = true;
      setChecking(true);
      setActionError(null);
      const generation = generationRef.current;
      const id = ++nextIdRef.current;

      let result: GateOutcome;
      try {
        const answer = await gateService.checkIn(session, code, activeForm.id);
        result = outcomeFromAnswer(id, code, source, answer);
      } catch (cause) {
        if (generation !== generationRef.current) return;
        if (cause instanceof GateSessionError) {
          sessionLost();
          return;
        }
        result = { id, code, source, verdict: 'error', ticket: null, otherEventTitle: null, message: messageOf(cause) };
      }
      if (generation !== generationRef.current) return;

      busyRef.current = false;
      setChecking(false);
      showOutcome(result);
      setRecent((list) =>
        [{ id, code, verdict: result.verdict, name: result.ticket?.attendeeName ?? null, at: Date.now() }, ...list].slice(
          0,
          RECENT_LIMIT
        )
      );
      signalGate(VERDICT_SIGNAL[result.verdict]);
      if (result.verdict !== 'error') void loadStats();
    },
    [session, activeForm, sessionLost, showOutcome, loadStats]
  );

  /**
   * What the camera read. Anything that is not a ticket code (a poster's QR, a payment code) is
   * ignored outright rather than shown as "not valid", so a guard is not interrupted by the
   * advert on the wall behind the queue.
   *
   * The repeat window slides: a code still in front of the camera keeps renewing it, so it fires
   * again only after it has been out of view for three seconds. Codes that were not acted on --
   * a second QR in the same frame while the first is checked -- are left unmarked, so they are
   * read as soon as the camera is back.
   */
  const handleScanned = useCallback(
    (values: string[]) => {
      const now = Date.now();
      const seen = seenRef.current;
      const idle = !busyRef.current && !outcomeRef.current;
      let fresh: string | null = null;

      for (const value of values) {
        const raw = value.trim();
        // A link is a ticket only if it ends in /t/<code>; any other URL (a poster, a menu) is
        // skipped even when its last path segment happens to look like a code.
        if (raw.includes('/') && !/\/t\/[^/?#]+(?:[?#].*)?$/.test(raw)) continue;
        const code = normalizeTicketCode(raw);
        if (!isTicketCode(code)) continue;
        const last = seen.get(code);
        if (last !== undefined && now - last < REPEAT_WINDOW_MS) {
          seen.set(code, now);
          continue;
        }
        if (idle && fresh === null) {
          fresh = code;
          seen.set(code, now);
        }
      }

      if (seen.size > 100) {
        for (const [code, at] of seen) if (now - at > 60_000) seen.delete(code);
      }
      if (fresh) void checkCode(fresh, 'scan');
    },
    [checkCode]
  );

  const advance = useCallback(() => {
    const current = outcomeRef.current;
    if (!current) return;
    // Restart the window from now, not from the scan: the person is usually still holding the
    // phone up when the camera comes back.
    // An error never answered the ticket, so the same QR should be read again straight away.
    if (current.verdict === 'error') seenRef.current.delete(current.code);
    else seenRef.current.set(current.code, Date.now());
    showOutcome(null);
    setActionError(null);
    if (current.source === 'typed') window.setTimeout(() => manualInputRef.current?.focus(), 0);
  }, [showOutcome]);

  const retry = useCallback(() => {
    const current = outcomeRef.current;
    if (!current) return;
    showOutcome(null);
    void checkCode(current.code, current.source);
  }, [checkCode, showOutcome]);

  const correct = useCallback(
    async (status: GateSettableStatus) => {
      const current = outcomeRef.current;
      if (!session || !current?.ticket) return;
      const generation = generationRef.current;
      setCorrecting({ id: current.id, status });
      setActionError(null);
      try {
        const ticket = await gateService.setStatus(session, current.ticket.id, status);
        if (generation !== generationRef.current) return;
        const verdict = verdictForStatus(status);
        if (outcomeRef.current?.id === current.id) showOutcome({ ...current, ticket, verdict });
        setRecent((list) => list.map((scan) => (scan.id === current.id ? { ...scan, verdict } : scan)));
        if (outcomeRef.current?.id === current.id) signalGate(status === 'present' ? 'success' : 'tick');
        void loadStats();
      } catch (cause) {
        if (generation !== generationRef.current) return;
        if (cause instanceof GateSessionError) {
          sessionLost();
          return;
        }
        if (outcomeRef.current?.id !== current.id) return;
        setActionError(messageOf(cause));
        signalGate('failure');
      } finally {
        if (generation === generationRef.current) setCorrecting((c) => (c?.id === current.id ? null : c));
      }
    },
    [session, sessionLost, showOutcome, loadStats]
  );

  const pickForm = (formId: string) => {
    setChosenFormId(formId);
    storeEvent(formId);
    setPicking(false);
    setPickerError(null);
  };

  const refreshForms = async () => {
    if (!session) return;
    const generation = generationRef.current;
    setRefreshingForms(true);
    setPickerError(null);
    try {
      const refreshed = await gateService.refresh(session);
      if (generation !== generationRef.current) return;
      setSession(refreshed);
      setConnectionWarning(null);
    } catch (cause) {
      if (generation !== generationRef.current) return;
      if (cause instanceof GateSessionError) {
        sessionLost();
        return;
      }
      setPickerError(messageOf(cause));
    } finally {
      if (generation === generationRef.current) setRefreshingForms(false);
    }
  };

  const signOut = () => {
    // Ends the session on the server as well as forgetting it here, so a token copied off this
    // phone earlier is dead too. Not awaited: the screen should not wait on the network.
    void gateService.logout(session).catch(() => undefined);
    endSession(null);
  };

  const toggleSound = () => {
    const on = !soundOn;
    setGateSoundOn(on);
    setSoundOn(on);
  };

  if (!session) {
    return (
      <GateSignIn
        notice={notice}
        onSignedIn={(signedIn) => {
          generationRef.current += 1;
          setSession(signedIn);
          setNotice(null);
          setConnectionWarning(null);
        }}
      />
    );
  }

  const verifierName = session.verifier.displayName || session.verifier.username;
  const iconButton = `flex h-11 w-11 shrink-0 items-center justify-center rounded-xl border border-white/10 bg-white/5 text-white/80 transition hover:border-white/30 hover:text-white ${gateFocus}`;

  return (
    <div className="min-h-dvh bg-ieee-ink text-white">
      <header inert={outcome !== null} className="sticky top-0 z-30 border-b border-white/10 bg-ieee-ink/95 backdrop-blur">
        <div className="mx-auto flex w-full max-w-lg items-center gap-3 px-4 py-3">
          <BrandLogo className="h-9 w-9 shrink-0" />
          <div className="min-w-0 flex-1">
            <h1 className="font-mono text-[11px] uppercase tracking-wider text-white/45">Gate check-in</h1>
            <p className="truncate text-sm font-semibold text-white">{verifierName}</p>
          </div>
          <button
            type="button"
            onClick={toggleSound}
            aria-pressed={soundOn}
            aria-label="Sounds"
            title={soundOn ? 'Turn scan sounds off' : 'Turn scan sounds on'}
            className={iconButton}
          >
            {soundOn ? <Volume2 className="h-5 w-5" aria-hidden="true" /> : <VolumeX className="h-5 w-5" aria-hidden="true" />}
          </button>
          <button
            type="button"
            onClick={() => setConfirmSignOut(true)}
            className={`flex h-11 shrink-0 items-center gap-1.5 rounded-xl border border-white/10 bg-white/5 px-3 text-sm font-semibold text-white/80 transition hover:border-white/30 hover:text-white ${gateFocus}`}
          >
            <LogOut className="h-4 w-4" aria-hidden="true" /> Sign out
          </button>
        </div>

        {activeForm && (
          <div className="mx-auto flex w-full max-w-lg items-center gap-2 px-4 pb-3">
            <CalendarCheck className="h-4 w-4 shrink-0 text-ieee-orange" aria-hidden="true" />
            <p className="min-w-0 flex-1 truncate text-sm font-medium text-white/85">
              <span className="sr-only">Checking in: </span>
              {activeForm.title}
            </p>
            {forms.length > 1 && (
              <button
                type="button"
                onClick={() => setPicking(true)}
                className={`flex min-h-9 shrink-0 items-center gap-1.5 rounded-lg px-2.5 text-xs font-semibold text-ieee-orange transition hover:bg-white/5 ${gateFocus}`}
              >
                <ArrowRightLeft className="h-3.5 w-3.5" aria-hidden="true" /> Switch event
              </button>
            )}
          </div>
        )}
      </header>

      <main inert={outcome !== null} className="mx-auto flex w-full max-w-lg flex-col gap-4 px-4 pb-12 pt-4">
        {!online && (
          <p role="alert" className="flex items-start gap-2 rounded-xl border border-rose-400/30 bg-rose-500/15 px-4 py-3 text-sm text-rose-100">
            <WifiOff className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
            This phone is offline. Tickets cannot be checked until it reconnects.
          </p>
        )}
        {online && connectionWarning && (
          <p role="status" className="flex items-start gap-2 rounded-xl border border-amber-300/30 bg-amber-400/10 px-4 py-3 text-sm text-amber-100">
            <CircleAlert className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
            {connectionWarning}
          </p>
        )}

        {activeForm ? (
          <>
            <GateCounts counts={stats?.formId === activeForm.id ? stats.counts : null} stale={statsStale} />
            <GateScanner paused={checking || outcome !== null} checking={checking} onCodes={handleScanned} />
            <GateManualEntry
              busy={checking || outcome !== null}
              inputRef={manualInputRef}
              onSubmit={(code) => void checkCode(code, 'typed')}
            />
            <GateRecentScans scans={recent} />
          </>
        ) : (
          <GateEventPicker
            forms={forms}
            currentId={chosenForm?.id ?? null}
            refreshing={refreshingForms}
            error={pickerError}
            onPick={pickForm}
            onRefresh={() => void refreshForms()}
            onCancel={picking && chosenForm ? () => setPicking(false) : undefined}
          />
        )}
      </main>

      {outcome && (
        <GateResult
          key={outcome.id}
          outcome={outcome}
          eventTitle={activeForm?.title ?? ''}
          correcting={correcting?.id === outcome.id ? correcting.status : null}
          actionError={actionError}
          onNext={advance}
          onRetry={retry}
          onSetStatus={(status) => void correct(status)}
        />
      )}

      <ConfirmModal
        open={confirmSignOut}
        title="Sign out of the gate?"
        description="You will need your username and password to sign back in on this phone."
        confirmLabel="Sign out"
        onConfirm={signOut}
        onCancel={() => setConfirmSignOut(false)}
      />
    </div>
  );
}
