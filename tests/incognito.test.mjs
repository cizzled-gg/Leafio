// node --test tests/incognito.test.mjs   (when an incognito message stops being shown)
import test from 'node:test';
import assert from 'node:assert/strict';
import { isExpired, nextExpiryIn, INCOG_MS } from '../public/leafio-safe.js';

const T = ms => ({ toMillis: () => ms });
const now = 10_000_000_000;

test('a message with no expiry is never hidden, however old', () => {
  assert.equal(isExpired({ createdAt: T(1) }, now), false); assert.equal(isExpired(null, now), false); assert.equal(isExpired({}, now), false);
});
test('an incognito message is hidden one hour after its SERVER time, not before', () => {
  const m = { createdAt: T(now - INCOG_MS + 1000), expireAt: T(now) };
  assert.equal(isExpired(m, now), false); assert.equal(isExpired(m, now + 999), false); assert.equal(isExpired(m, now + 1000), true);
});
test('the phone\'s own guess of the expiry does not matter (a wrong clock cannot hide or keep a message)', () => {
  assert.equal(isExpired({ createdAt: T(now - 60000), expireAt: T(now - 5 * 3600000) }, now), false);       // expiry in the past, but only a minute old
  assert.equal(isExpired({ createdAt: T(now - 2 * 3600000), expireAt: T(now + 99 * 3600000) }, now), true);   // expiry far ahead, but two hours old
});
test('a message whose server time has not arrived yet (just sent) is not hidden', () => {
  assert.equal(isExpired({ createdAt: null, expireAt: T(now + 1) }, now), false);
  assert.equal(isExpired({ createdAt: { pending: true }, expireAt: T(now) }, now), false);
});
test('nextExpiryIn: the soonest visible expiry, ignoring plain, deleted and already-expired messages', () => {
  const rows = [{ createdAt: T(now - 100) }, { createdAt: T(now - INCOG_MS + 5000), expireAt: T(1), deleted: true },
    { createdAt: T(now - INCOG_MS + 9000), expireAt: T(1) }, { createdAt: T(now - INCOG_MS + 3000), expireAt: T(1) }, { createdAt: T(now - 2 * INCOG_MS), expireAt: T(1) }];
  assert.equal(nextExpiryIn(rows, now), 3000);
  assert.equal(nextExpiryIn([{ createdAt: T(now) }], now), null); assert.equal(nextExpiryIn([], now), null);
});
