#!/usr/bin/env node
// Headless browser check of docs/index.html: loads a real lock file through the file input,
// confirms the page makes no network requests, and that hostile package names stay text.
// Needs an installed Chrome or Chromium (no downloads). Uses Chrome DevTools Protocol over Node's built-in WebSocket.
// Usage: node tools/browser-check.mjs [fixture-dir]   Exit 0 = pass, 3 = no browser found, 1 = failed.
import { spawn, execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const fixture = resolve(process.argv[2] || join(root, 'tests/fixtures/real/symfony_symfony-demo'));
const page = pathToFileURL(join(root, 'docs/index.html')).href;

function findBrowser() {
  const cands = process.env.CHROME ? [process.env.CHROME] : ['google-chrome', 'google-chrome-stable', 'chromium', 'chromium-browser', 'chrome',
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', '/c/Program Files/Google/Chrome/Application/chrome.exe'];
  for (const c of cands) { try { execFileSync(c, ['--version'], { stdio: 'ignore' }); return c; } catch { /* next */ } }
  return null;
}
const chrome = findBrowser();
if (!chrome) { console.log('SKIP: no Chrome or Chromium found'); process.exit(3); }

const profile = mkdtempSync(join(tmpdir(), 'scanchk-'));
const port = 9300 + Math.floor(Math.random() * 600);
const proc = spawn(chrome, ['--headless=new', '--disable-gpu', '--no-first-run', '--no-default-browser-check', '--remote-debugging-port=' + port, '--user-data-dir=' + profile, 'about:blank'], { stdio: 'ignore' });
let failed = 0;
const check = (name, ok, extra) => { console.log((ok ? 'PASS ' : 'FAIL ') + name + (extra ? ' - ' + extra : '')); if (!ok) failed++; };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function main() {
  let targets;
  for (let i = 0; i < 60; i++) { try { targets = await (await fetch('http://127.0.0.1:' + port + '/json')).json(); if (targets.length) break; } catch { /* wait */ } await sleep(250); }
  const t = targets && targets.find((x) => x.type === 'page');
  if (!t) throw new Error('browser did not start');
  const ws = new WebSocket(t.webSocketDebuggerUrl);
  await new Promise((res, rej) => { ws.onopen = res; ws.onerror = () => rej(new Error('ws failed')); });
  let id = 0; const waiting = new Map(); const requests = []; const consoleErrors = [];
  ws.onmessage = (m) => {
    const d = JSON.parse(m.data);
    if (d.id && waiting.has(d.id)) { waiting.get(d.id)(d); waiting.delete(d.id); }
    else if (d.method === 'Network.requestWillBeSent') requests.push(d.params.request.url);
    else if (d.method === 'Runtime.exceptionThrown') consoleErrors.push(d.params.exceptionDetails.text);
  };
  const send = (method, params = {}) => new Promise((res, rej) => { const i = ++id; waiting.set(i, (d) => (d.error ? rej(new Error(method + ': ' + d.error.message)) : res(d.result))); ws.send(JSON.stringify({ id: i, method, params })); });
  const ev = async (expr) => { const r = await send('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true }); if (r.exceptionDetails) throw new Error('eval: ' + JSON.stringify(r.exceptionDetails.exception || r.exceptionDetails.text)); return r.result.value; };
  await send('Page.enable'); await send('Network.enable'); await send('Runtime.enable'); await send('DOM.enable');
  await send('Page.navigate', { url: page });
  for (let i = 0; i < 40 && (await ev('document.readyState')) !== 'complete'; i++) await sleep(100);

  check('page defines PhpScan', (await ev('typeof window.PhpScan.scan')) === 'function');
  check('CSP meta present', (await ev(`document.querySelector('meta[http-equiv="Content-Security-Policy"]').content.includes("connect-src 'none'")`)));
  check('fetch() is blocked by the page policy', (await ev(`fetch('http://127.0.0.1:9/probe').then(() => 'sent', () => 'blocked')`)) === 'blocked');

  // 1. real files through the real file input
  const doc = await send('DOM.getDocument', { depth: 1 });
  const node = await send('DOM.querySelector', { nodeId: doc.root.nodeId, selector: '#files' });
  await send('DOM.setFileInputFiles', { nodeId: node.nodeId, files: [join(fixture, 'composer.json'), join(fixture, 'composer.lock')] });
  let text = '';
  for (let i = 0; i < 60; i++) { text = await ev('document.getElementById("out").innerText'); if (text) break; await sleep(150); }
  check('real files produce a report', /Moving to a newer PHP/.test(text), text.split('\n').slice(0, 3).join(' | '));
  check('report shows verdict and limits', /What this scan cannot see/.test(text) && /Result/.test(text));
  console.log('--- report text (first 25 lines) ---\n' + text.split('\n').slice(0, 25).join('\n') + '\n---');

  // 2. hostile input stays text
  const evil = '<img src=x onerror="window.__pwn=1"><script>window.__pwn=2<\\/script>';
  const lockEvil = JSON.stringify({ packages: [{ name: evil + '/pkg\u202e', version: '<b>1</b>', require: { php: '>=5.3' }, abandoned: '<i>x</i>' }, { name: 'a/b', require: { php: '^7.4' } }] });
  await ev(`document.getElementById('pjson').value = ${JSON.stringify(JSON.stringify({ name: evil, require: { php: '^7.4' } }))}; document.getElementById('plock').value = ${JSON.stringify(lockEvil)}; document.getElementById('go').click(); 1`);
  await sleep(300);
  check('hostile names create no elements', (await ev(`document.querySelectorAll('#out img, #out script, #out b, #out i').length`)) === 0);
  check('hostile names did not execute', (await ev('window.__pwn === undefined')));
  check('hostile text is shown literally', (await ev(`document.getElementById('out').innerText.includes('<img src=x')`)));

  // 3. malformed input gives a clear error
  await ev(`document.getElementById('pjson').value = '{not json'; document.getElementById('plock').value = ''; document.getElementById('go').click(); 1`);
  await sleep(200);
  check('malformed JSON shows an error', /not valid JSON/.test(await ev('document.getElementById("out").innerText')));

  const external = requests.filter((u) => !u.startsWith('file:') && !u.startsWith('about:') && !u.startsWith('blob:') && !u.startsWith('data:'));
  check('no network requests were made', external.length === 0, external.length ? external.join(', ') : requests.length + ' request(s), all file:');
  check('no script exceptions', consoleErrors.length === 0, consoleErrors.join('; '));
  ws.close();
}
try { await main(); } catch (e) { console.log('FAIL ' + e.message); failed++; }
proc.kill();
await sleep(300);
try { rmSync(profile, { recursive: true, force: true }); } catch { /* ignore */ }
console.log(failed ? failed + ' check(s) failed' : 'browser check passed (' + chrome + ')');
process.exit(failed ? 1 : 0);
