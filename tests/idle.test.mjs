// node --test tests/idle.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { createIdleMonitor } from '../public/leafio-idle.js';

const make = (over = {}) => {
  let t = 1_000_000; const ev = [];
  const mon = createIdleMonitor({ now: () => t, idleMs: 600000, warnMs: 30000, onWarn: (on, s) => ev.push(['warn', on, s]), onTimeout: () => ev.push(['timeout']), ...over });
  return { mon, ev, adv: ms => { t += ms; }, now: () => t };
};

test('stays quiet while the person is active', () => {
  const { mon, ev, adv } = make();
  for (let i = 0; i < 100; i++) { adv(5000); mon.touch(); assert.equal(mon.tick(), 'ok'); }
  assert.deepEqual(ev, []);
});
test('warns 30 s before, then signs out at 10 minutes', () => {
  const { mon, ev, adv } = make();
  adv(569000); assert.equal(mon.tick(), 'ok');
  adv(1000);   assert.equal(mon.tick(), 'warn');
  assert.deepEqual(ev, [['warn', true, 30]]);
  adv(29000);  assert.equal(mon.tick(), 'ok');           // already warned: no repeat
  adv(1000);   assert.equal(mon.tick(), 'timeout');
  assert.deepEqual(ev.at(-1), ['timeout']);
});
test('activity during the warning cancels it and restarts the clock', () => {
  const { mon, ev, adv } = make();
  adv(575000); mon.tick(); mon.touch();
  assert.deepEqual(ev, [['warn', true, 25], ['warn', false, 0]]);
  adv(100000); assert.equal(mon.tick(), 'ok');
});
test('a machine that slept for an hour times out the moment it wakes', () => {
  const { mon, ev, adv } = make();
  adv(3_600_000); assert.equal(mon.tick(), 'timeout');
  assert.deepEqual(ev, [['timeout']]);
});
test('after timeout it is inert (no double sign-out, touch cannot revive it)', () => {
  const { mon, ev, adv } = make();
  adv(700000); mon.tick(); mon.touch(); adv(1000);
  assert.equal(mon.tick(), 'done');
  assert.equal(ev.filter(e => e[0] === 'timeout').length, 1);
});
test('stop() disarms it (used on sign-out)', () => {
  const { mon, ev, adv } = make();
  mon.stop(); adv(9_999_999); assert.equal(mon.tick(), 'done'); assert.deepEqual(ev, []);
});
