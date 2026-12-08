// v1.8.1: the lag fix must not quietly come back. These are cheap text checks on the stylesheet and page.
import test from 'node:test'; import assert from 'node:assert/strict'; import { readFileSync } from 'node:fs';
const css = readFileSync(new URL('../public/style.css', import.meta.url), 'utf8');
const html = readFileSync(new URL('../public/index.html', import.meta.url), 'utf8');
test('no live blur on any panel (backdrop-filter re-blurs everything behind it every frame)', () => assert.ok(!/backdrop-filter/.test(css)));
test('no blurred full-window blob (filter:blur on a large element is repainted every frame)', () => assert.ok(!/filter:\s*blur/.test(css)));
test('the page background does not animate', () => { const m = css.match(/#aurora\{[^}]*\}/g) || []; assert.ok(m.length >= 1 && m.every(b => !/animation/.test(b))); assert.ok(!/@keyframes drift/.test(css)); });
test('the background markup is a single element', () => assert.ok(/<div id="aurora"><\/div>/.test(html)));
