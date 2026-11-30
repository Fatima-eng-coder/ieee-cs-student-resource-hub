/**
 * Sound and vibration for a scan result.
 *
 * A guard at a busy entrance is looking at the person in front of them, not at the phone, so the
 * phone has to say yes or no without being read: a short rising chirp to admit, two flat beeps
 * for somebody who is already inside, a low buzz for anything that should stop them. The
 * vibration patterns have the same shape, for a hall too loud to hear the speaker.
 *
 * Both are best effort everywhere. iPhones have no Vibration API at all, and every browser keeps a
 * page silent until the person has touched it. The audio context is therefore created -- or woken
 * after the phone locked -- by primeGateSound(), which the page runs on every tap; a beep asked
 * for before the first tap is simply not heard. Nothing here may throw into the scan loop.
 */

export type GateSignal = 'success' | 'warning' | 'failure' | 'tick';

const SOUND_KEY = 'ieeecscui:verifier-sound';

const VIBRATION: Record<GateSignal, number[]> = {
  success: [70],
  warning: [90, 70, 90],
  failure: [240, 90, 240],
  tick: [30],
};

/** [frequency in Hz, start offset in s, length in s, waveform, peak volume] */
type Note = [number, number, number, OscillatorType, number];

const NOTES: Record<GateSignal, Note[]> = {
  success: [
    [880, 0, 0.09, 'sine', 0.3],
    [1320, 0.1, 0.16, 'sine', 0.3],
  ],
  warning: [
    [620, 0, 0.13, 'triangle', 0.35],
    [620, 0.2, 0.13, 'triangle', 0.35],
  ],
  // A square wave carries over crowd noise far better than a sine; quieter, because it is harsh.
  failure: [[170, 0, 0.45, 'square', 0.16]],
  tick: [],
};

let context: AudioContext | null = null;
let unlocked = false;
let soundOn = readSoundPreference();

function readSoundPreference(): boolean {
  try {
    return localStorage.getItem(SOUND_KEY) !== 'off';
  } catch {
    return true;
  }
}

export function isGateSoundOn(): boolean {
  return soundOn;
}

/** Remembered on this phone: a quiet venue (a seminar hall mid-talk) wants the gate silent. */
export function setGateSoundOn(on: boolean): void {
  soundOn = on;
  try {
    if (on) localStorage.removeItem(SOUND_KEY);
    else localStorage.setItem(SOUND_KEY, 'off');
  } catch {
    // A private window may refuse storage; the choice still holds until the tab is closed.
  }
  if (on) primeGateSound();
}

/**
 * Creates the audio context, or resumes it, from inside a tap. Cheap enough to run on every
 * pointerdown: iOS suspends the context again whenever the phone locks or a call comes in, and
 * the next tap is the only moment it may be woken.
 */
export function primeGateSound(): void {
  if (!soundOn) return;
  try {
    if (context?.state === 'closed') {
      context = null;
      unlocked = false;
    }
    if (!context) {
      const scope = window as unknown as { AudioContext?: typeof AudioContext; webkitAudioContext?: typeof AudioContext };
      // webkitAudioContext: iPhones before iOS 14.5, still common on hand-me-down phones.
      const Context = typeof scope.AudioContext === 'function' ? scope.AudioContext : scope.webkitAudioContext;
      if (!Context) return;
      context = new Context();
    }
    const audio = context;
    if (audio.state !== 'running') void audio.resume().catch(() => undefined);
    if (!unlocked) {
      // Older iOS only lets sound out once something has actually played inside a tap, so play
      // one silent sample now and the real beeps later are allowed through.
      const silence = audio.createBufferSource();
      silence.buffer = audio.createBuffer(1, 1, 22050);
      silence.connect(audio.destination);
      silence.start(0);
      unlocked = true;
    }
  } catch {
    context = null;
  }
}

function playNote(audio: AudioContext, [frequency, offset, length, wave, peak]: Note): void {
  const start = audio.currentTime + offset;
  const oscillator = audio.createOscillator();
  const gain = audio.createGain();
  oscillator.type = wave;
  oscillator.frequency.setValueAtTime(frequency, start);
  // A few milliseconds of ramp at each end; a tone that starts or stops at full volume clicks.
  gain.gain.setValueAtTime(0.0001, start);
  gain.gain.exponentialRampToValueAtTime(peak, start + 0.012);
  gain.gain.exponentialRampToValueAtTime(0.0001, start + length);
  oscillator.connect(gain);
  gain.connect(audio.destination);
  oscillator.start(start);
  oscillator.stop(start + length + 0.03);
}

export function signalGate(signal: GateSignal): void {
  try {
    if (typeof navigator.vibrate === 'function') navigator.vibrate(VIBRATION[signal]);
  } catch {
    // Some browsers throw rather than ignore a vibration before the first tap.
  }

  if (!soundOn || !context || context.state !== 'running') return;
  try {
    for (const note of NOTES[signal]) playNote(context, note);
  } catch {
    // Sound is a courtesy; the colour on screen is the answer.
  }
}
