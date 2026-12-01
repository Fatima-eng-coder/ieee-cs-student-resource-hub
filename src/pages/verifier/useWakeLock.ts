import { useEffect } from 'react';

/**
 * Keeps the screen on while `active`.
 *
 * Between people a guard holds the phone at their side. With the usual 30-second screen timeout
 * the next person in the queue meets a locked phone, and after the unlock the camera has to start
 * all over again. Browsers drop the lock whenever the tab is hidden, so it is taken again each time
 * the page comes back into view. Where the Screen Wake Lock API is missing (iPhones before iOS
 * 16.4) or the request is refused (battery saver), this does nothing and the phone's own timeout
 * applies -- the page still works, it just sleeps.
 */
export function useWakeLock(active: boolean): void {
  useEffect(() => {
    if (!active || !('wakeLock' in navigator)) return;

    let sentinel: WakeLockSentinel | null = null;
    let requesting = false;
    let stopped = false;

    const acquire = async () => {
      if (stopped || requesting || sentinel || document.visibilityState !== 'visible') return;
      requesting = true;
      try {
        const lock = await navigator.wakeLock.request('screen');
        if (stopped) {
          void lock.release().catch(() => undefined);
          return;
        }
        sentinel = lock;
        lock.addEventListener('release', () => {
          if (sentinel === lock) sentinel = null;
        });
      } catch {
        // Refused; the screen follows its normal timeout.
      } finally {
        requesting = false;
      }
    };

    const onVisibility = () => {
      void acquire();
    };

    void acquire();
    document.addEventListener('visibilitychange', onVisibility);

    return () => {
      stopped = true;
      document.removeEventListener('visibilitychange', onVisibility);
      const lock = sentinel;
      sentinel = null;
      if (lock) void lock.release().catch(() => undefined);
    };
  }, [active]);
}
