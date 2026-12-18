#!/usr/bin/env node
// PHP upgrade readiness scan, command line. Reads composer.json and composer.lock from a directory.
// Usage: node bin/scan.mjs <dir> [--json] [--today YYYY-MM-DD]
// Makes no network calls and runs nothing from the scanned directory.
import { createRequire } from 'node:module';
import { readFileSync, statSync, existsSync } from 'node:fs';
import { join, basename, dirname, resolve } from 'node:path';

const core = createRequire(import.meta.url)('../src/core.cjs');

const USAGE = 'Usage: node bin/scan.mjs <dir> [--json] [--today YYYY-MM-DD]\n  <dir> holds composer.json and composer.lock (a path to either file also works).\n';

function parseArgs(argv) {
  const o = { json: false, today: null, target: null };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--json') o.json = true;
    else if (a === '--today') o.today = argv[++i];
    else if (a === '-h' || a === '--help') o.help = true;
    else if (a.startsWith('--')) throw new Error('Unknown option ' + core.clean(a, 40));
    else if (o.target === null) o.target = a;
    else throw new Error('Only one directory can be scanned at a time.');
  }
  return o;
}

function localToday() {
  const d = new Date();
  const p = (n) => String(n).padStart(2, '0');
  return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate());
}

function readIfPresent(path, label, errors) {
  if (!existsSync(path)) return null;
  try {
    const st = statSync(path);
    if (!st.isFile()) { errors.push(label + ' is not a regular file'); return null; }
    if (st.size > core.MAX_INPUT_BYTES) { errors.push(label + ' is larger than ' + core.MAX_INPUT_BYTES / 1048576 + ' MB; refusing to read it'); return null; }
    return readFileSync(path, 'utf8');
  } catch (e) { errors.push('cannot read ' + label + ': ' + e.code); return null; }
}

let opts;
try { opts = parseArgs(process.argv.slice(2)); } catch (e) { process.stderr.write(e.message + '\n' + USAGE); process.exit(2); }
if (opts.help || !opts.target) { process.stderr.write(USAGE); process.exit(opts.help ? 0 : 2); }

let dir = resolve(opts.target);
try {
  const st = statSync(dir);
  if (st.isFile()) {
    const b = basename(dir);
    if (b !== 'composer.json' && b !== 'composer.lock') { process.stderr.write('Give a directory, or a composer.json / composer.lock path.\n'); process.exit(2); }
    dir = dirname(dir);
  }
} catch { process.stderr.write('No such directory: ' + core.clean(opts.target, 200) + '\n'); process.exit(2); }

const ioErrors = [];
const composerJson = readIfPresent(join(dir, 'composer.json'), 'composer.json', ioErrors);
const composerLock = readIfPresent(join(dir, 'composer.lock'), 'composer.lock', ioErrors);
const report = core.scan({ composerJson, composerLock, today: opts.today || localToday() });
if (ioErrors.length) { report.ok = false; report.errors.push(...ioErrors); }
if (!report.ok && composerJson === null && composerLock === null && !ioErrors.length) {
  report.errors = ['No composer.json or composer.lock found in ' + core.clean(dir, 200) + '.'];
}
process.stdout.write(opts.json ? JSON.stringify(report, null, 2) + '\n' : core.formatText(report));
process.exit(report.ok ? 0 : 2);
