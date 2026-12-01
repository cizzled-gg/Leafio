/* Idle sign-out monitor. Pure (injectable clock) so it is unit-tested without a browser.
   touch() on any user activity; tick() every few seconds. A laptop that slept for an hour sees a large idle
   gap on wake-up and times out immediately, which is the point: the cached decryption key must not outlive the person. */
export function createIdleMonitor({ now = () => Date.now(), idleMs = 10 * 60 * 1000, warnMs = 30 * 1000, onWarn, onTimeout } = {}) {
  let last = now(), warned = false, done = false;
  return {
    touch() {
      if (done) return;
      last = now();
      if (warned) { warned = false; if (onWarn) onWarn(false, 0); }
    },
    tick() {
      if (done) return 'done';
      const idle = now() - last;
      if (idle >= idleMs) { done = true; if (onTimeout) onTimeout(); return 'timeout'; }
      if (idle >= idleMs - warnMs && !warned) { warned = true; if (onWarn) onWarn(true, Math.ceil((idleMs - idle) / 1000)); return 'warn'; }
      return 'ok';
    },
    stop() { done = true; }
  };
}
