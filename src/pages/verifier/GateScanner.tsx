import { useCallback, useEffect, useRef, useState } from 'react';
import {
  Scanner,
  type IDetectedBarcode,
  type IScannerComponents,
  type IScannerError,
  type IScannerHandle,
  type IScannerProps,
} from '@yudiel/react-qr-scanner';
import { CameraOff, Flashlight, FlashlightOff, LoaderCircle, RefreshCw, RotateCw } from 'lucide-react';
import { SITE_URL } from '@/config/site';
// Registers the self-hosted decoder before the Scanner below can build its first detector.
import { retryScannerDecoder } from './scannerEngine';
import { gateCard, gateFocus, gateOutlineButton, gatePrimaryButton } from './gateUi';

/*
 * Kept outside the component so their identity never changes: the Scanner compares constraints
 * to decide whether to restart the camera, and a fresh object each render would make it think
 * they had.
 */
const FORMATS: IScannerProps['formats'] = ['qr_code'];

const CONSTRAINTS: MediaTrackConstraints = {
  facingMode: { ideal: 'environment' },
  // The library's defaults demand at least 640x640, which some budget phones' rear cameras cannot
  // give, and the camera then refuses to start at all. The same size as a preference keeps the
  // picture sharp enough to read a QR off another phone's screen without that hard floor.
  width: { ideal: 1280 },
  height: { ideal: 720 },
};

// Our own viewfinder and torch button below: the built-in ones are red (which at a gate reads as
// "rejected") and their torch button is too small to hit reliably with a thumb.
const COMPONENTS: IScannerComponents = { finder: false, torch: false, onOff: false, zoom: false };

type TorchCapabilities = MediaTrackCapabilities & { torch?: boolean };
type TorchConstraintSet = MediaTrackConstraintSet & { torch?: boolean };

function torchCapable(track: MediaStreamTrack): boolean {
  try {
    if (typeof track.getCapabilities !== 'function') return false;
    return (track.getCapabilities() as TorchCapabilities).torch === true;
  } catch {
    return false;
  }
}

async function applyTorch(track: MediaStreamTrack, on: boolean): Promise<boolean> {
  try {
    const torch: TorchConstraintSet = { torch: on };
    await track.applyConstraints({ advanced: [torch] });
    return true;
  } catch {
    return false;
  }
}

function usePageHidden(): boolean {
  const [hidden, setHidden] = useState(() => document.visibilityState === 'hidden');
  useEffect(() => {
    const update = () => setHidden(document.visibilityState === 'hidden');
    document.addEventListener('visibilitychange', update);
    return () => document.removeEventListener('visibilitychange', update);
  }, []);
  return hidden;
}

/** What went wrong with the camera, in words a guard can act on. */
function cameraHelp(error: IScannerError): { title: string; body: string; steps: string[] } {
  switch (error.kind) {
    case 'permission-denied':
    case 'security':
      return {
        title: 'Camera access is blocked',
        body: 'This page needs the camera to read tickets. Allow it, then tap Try again.',
        steps: [
          'iPhone (Safari): tap aA in the address bar, then Website Settings → Camera → Allow.',
          'Android (Chrome): tap the icon to the left of the address, then Permissions → Camera → Allow.',
          'Still blocked? Check the phone’s Settings → Safari (or Chrome) → Camera, then reload this page.',
        ],
      };
    case 'no-camera':
      return {
        title: 'No camera found',
        body: 'This device does not have a camera the browser can use. Type codes in the box below, or sign in on a phone.',
        steps: [],
      };
    case 'in-use':
      return {
        title: 'The camera is busy',
        body: 'Another app or tab is using the camera (a video call, usually). Close it, then tap Try again.',
        steps: [],
      };
    case 'insecure-context':
      return {
        title: 'The camera needs a secure link',
        body: `Browsers only allow the camera on https:// pages. Open ${SITE_URL}/verifier instead.`,
        steps: [],
      };
    case 'unsupported':
      return {
        title: 'This browser cannot use the camera',
        body: 'Open this page in Safari on an iPhone or Chrome on Android. Browsers inside apps such as WhatsApp or Instagram often block the camera.',
        steps: [],
      };
    default:
      return {
        title: 'The scanner could not start',
        body: 'Tap Try again. If it keeps failing, reload the page — and if you opened the link inside WhatsApp or another app, open it in Safari or Chrome instead.',
        steps: [],
      };
  }
}

/**
 * The camera at the gate.
 *
 * It only reports what it reads; deciding what a code means, and what to show, is the page's job.
 * `paused` stops the camera outright (the Scanner keeps the last frame on screen) while a result
 * is up or a code is being checked, so nothing else can be read in the meantime and the phone is
 * not spending battery on frames nobody will use. The page being hidden pauses it the same way:
 * iOS kills a camera stream in a backgrounded tab and does not bring it back, so the only reliable
 * way to have a working camera after the guard glances at a message is to start it fresh.
 */
export default function GateScanner({
  paused,
  checking,
  onCodes,
}: {
  paused: boolean;
  /** A code is with the server; shows a "Checking" veil over the frozen frame. */
  checking: boolean;
  onCodes: (values: string[]) => void;
}) {
  const hidden = usePageHidden();
  const scannerRef = useRef<IScannerHandle>(null);
  const trackRef = useRef<MediaStreamTrack | null>(null);
  const torchWantedRef = useRef(false);

  /** Bumped by Try again: a new key gives a fresh Scanner, camera request and detector. */
  const [attempt, setAttempt] = useState(0);
  const [failure, setFailure] = useState<IScannerError | null>(() =>
    window.isSecureContext ? null : { kind: 'insecure-context', message: '', cause: null }
  );
  const autoRetriedRef = useRef(false);
  const [live, setLive] = useState(false);
  const [torchAvailable, setTorchAvailable] = useState(false);
  const [torchOn, setTorchOn] = useState(false);

  const stopped = paused || hidden;
  const stoppedRef = useRef(stopped);
  stoppedRef.current = stopped;

  const handleScan = useCallback(
    (codes: IDetectedBarcode[]) => {
      const values = codes.map((code) => code.rawValue).filter(Boolean);
      if (values.length > 0) onCodes(values);
    },
    [onCodes]
  );

  const handleError = useCallback((error: IScannerError) => {
    // A camera start interrupted by a stop (a result arriving just as it restarted) is not worth
    // a panel; one quiet retry clears it. A second one in a row is real.
    if (error.kind === 'aborted' && !autoRetriedRef.current) {
      autoRetriedRef.current = true;
      setAttempt((n) => n + 1);
      return;
    }
    setFailure(error);
  }, []);

  /*
   * The Scanner does not say when its camera is running or what it can do, but it does hand out
   * the stream. Polling it is cheap and catches every restart -- each pause and resume brings a
   * new track, which starts with the torch off -- so the light the guard switched on comes back
   * on by itself after every result.
   */
  useEffect(() => {
    if (failure) return;
    const timer = window.setInterval(() => {
      const track = scannerRef.current?.getStream()?.getVideoTracks()[0] ?? null;
      const current = track && track.readyState === 'live' ? track : null;
      if (current === trackRef.current) return;
      trackRef.current = current;
      setLive(current !== null);
      if (!current) return;
      // The camera can be taken away while the page stays visible (another app grabs it, the
      // permission is revoked). The library never restarts by itself, so a fresh Scanner either
      // gets the camera back or reports why not, which brings up the help panel. Its own stop()
      // does not fire 'ended', so pausing for a result does not trip this.
      current.addEventListener(
        'ended',
        () => {
          if (!stoppedRef.current) setAttempt((n) => n + 1);
        },
        { once: true }
      );
      autoRetriedRef.current = false;
      const capable = torchCapable(current);
      setTorchAvailable(capable);
      if (capable && torchWantedRef.current) void applyTorch(current, true);
    }, 400);
    return () => window.clearInterval(timer);
  }, [failure, attempt]);

  const toggleTorch = async () => {
    const next = !torchWantedRef.current;
    torchWantedRef.current = next;
    setTorchOn(next);
    const track = trackRef.current;
    if (track && !(await applyTorch(track, next))) {
      torchWantedRef.current = !next;
      setTorchOn(!next);
    }
  };

  const retry = () => {
    retryScannerDecoder();
    autoRetriedRef.current = false;
    trackRef.current = null;
    setLive(false);
    setFailure(window.isSecureContext ? null : { kind: 'insecure-context', message: '', cause: null });
    setAttempt((n) => n + 1);
  };

  if (failure) {
    const help = cameraHelp(failure);
    return (
      <section role="alert" aria-labelledby="gate-camera-problem" className={`${gateCard} p-5`}>
        <div className="flex items-start gap-3">
          <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-rose-500/15">
            <CameraOff className="h-5 w-5 text-rose-300" aria-hidden="true" />
          </span>
          <div className="min-w-0">
            <h2 id="gate-camera-problem" className="font-display text-lg font-bold text-white">
              {help.title}
            </h2>
            <p className="mt-1 text-sm leading-relaxed text-white/75 [overflow-wrap:anywhere]">{help.body}</p>
          </div>
        </div>

        {help.steps.length > 0 && (
          <ol className="mt-4 flex list-decimal flex-col gap-2 pl-5 text-sm leading-relaxed text-white/75 marker:text-white/40">
            {help.steps.map((step) => (
              <li key={step}>{step}</li>
            ))}
          </ol>
        )}

        <p className="mt-4 rounded-xl bg-white/5 px-4 py-3 text-sm text-white/80">
          Meanwhile, type the code printed under each QR into the box below.
        </p>

        <div className="mt-4 grid gap-2.5 sm:grid-cols-2">
          {failure.kind === 'insecure-context' ? (
            <a href={`${SITE_URL}/verifier`} className={gatePrimaryButton}>
              Open the secure page
            </a>
          ) : (
            <button type="button" onClick={retry} className={gatePrimaryButton}>
              <RefreshCw className="h-5 w-5" aria-hidden="true" /> Try again
            </button>
          )}
          <button type="button" onClick={() => window.location.reload()} className={gateOutlineButton}>
            <RotateCw className="h-4 w-4" aria-hidden="true" /> Reload page
          </button>
        </div>

        {failure.message && failure.kind !== 'insecure-context' && (
          <p className="mt-3 font-mono text-[11px] leading-relaxed text-white/35 [overflow-wrap:anywhere]">
            Details for the web team: {failure.kind} — {failure.message}
          </p>
        )}
      </section>
    );
  }

  return (
    <section aria-label="Camera" className="relative aspect-square w-full overflow-hidden rounded-3xl bg-black shadow-xl">
      <Scanner
        key={attempt}
        ref={scannerRef}
        onScan={handleScan}
        onError={handleError}
        formats={FORMATS}
        constraints={CONSTRAINTS}
        components={COMPONENTS}
        paused={stopped}
        sound={false}
        // Every sighting is reported (at most twice a second) so the page can tell a code that is
        // still being held up from one shown again; it does its own "same code twice" filtering.
        allowMultiple
        scanDelay={500}
        // How often a frame is decoded. The default 500 ms feels sluggish at a queue; much faster
        // than this only warms the phone without reading anything sooner.
        retryDelay={150}
        // The first start on a slow phone, permission prompt aside, can take a few seconds.
        startTimeoutMs={10000}
      />

      {/* Viewfinder */}
      <div aria-hidden="true" className="pointer-events-none absolute inset-0 flex items-center justify-center">
        <div className="relative aspect-square w-[68%]">
          <span className="absolute left-0 top-0 h-[18%] w-[18%] rounded-tl-2xl border-l-4 border-t-4 border-ieee-orange" />
          <span className="absolute right-0 top-0 h-[18%] w-[18%] rounded-tr-2xl border-r-4 border-t-4 border-ieee-orange" />
          <span className="absolute bottom-0 left-0 h-[18%] w-[18%] rounded-bl-2xl border-b-4 border-l-4 border-ieee-orange" />
          <span className="absolute bottom-0 right-0 h-[18%] w-[18%] rounded-br-2xl border-b-4 border-r-4 border-ieee-orange" />
        </div>
      </div>

      {!stopped && !live && (
        <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center gap-2 bg-black/60 text-white/80">
          <LoaderCircle className="h-7 w-7 animate-spin" aria-hidden="true" />
          <p className="text-sm font-medium">Starting camera…</p>
        </div>
      )}

      {checking && (
        <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center gap-2 bg-black/70 text-white">
          <LoaderCircle className="h-9 w-9 animate-spin" aria-hidden="true" />
          <p className="text-base font-semibold">Checking ticket…</p>
        </div>
      )}

      <p className="sr-only" role="status" aria-live="polite">
        {checking ? 'Checking ticket' : ''}
      </p>

      {!stopped && live && (
        <p className="pointer-events-none absolute inset-x-0 bottom-0 bg-gradient-to-t from-black/70 to-transparent px-4 pb-4 pt-10 text-center text-sm font-medium text-white/90">
          Point the camera at the ticket’s QR code
        </p>
      )}

      {torchAvailable && live && !stopped && (
        <button
          type="button"
          onClick={() => void toggleTorch()}
          aria-pressed={torchOn}
          aria-label="Flashlight"
          title={torchOn ? 'Turn the flashlight off' : 'Turn the flashlight on'}
          className={`absolute right-3 top-3 flex h-12 w-12 items-center justify-center rounded-full border transition ${
            torchOn ? 'border-amber-300 bg-amber-300 text-slate-950' : 'border-white/30 bg-black/50 text-white'
          } ${gateFocus}`}
        >
          {torchOn ? <Flashlight className="h-5 w-5" aria-hidden="true" /> : <FlashlightOff className="h-5 w-5" aria-hidden="true" />}
        </button>
      )}
    </section>
  );
}
