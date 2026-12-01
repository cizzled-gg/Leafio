// Real-browser load test (stubbed Firebase): does the page boot without errors, and does the login screen render?
import { open } from './harness.mjs';
const h = await open();
await h.page.goto(h.url, { waitUntil: 'load' });
await h.page.waitForTimeout(800);
const info = await h.page.evaluate(() => ({ title: document.title, bodyText: document.body.innerText.slice(0, 300), ids: [...document.querySelectorAll('[id]')].length }));
console.log(JSON.stringify(info));
await h.page.screenshot({ path: process.env.SHOT || '/tmp/login.png' });
console.log(h.problems.length ? 'PROBLEMS:\n' + h.problems.join('\n') : 'NO PAGE ERRORS');
await h.close(); process.exit(h.problems.length ? 1 : 0);
