import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { readFileSync, mkdtempSync, symlinkSync, realpathSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { corpus, VERSIONS } from './corpus.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const core = createRequire(import.meta.url)('../src/core.cjs');
const ok = (c, v) => core.satisfies(c, v);

test('caret: ^ semantics incl. zero-major rules', () => {
  assert.equal(ok('^8.1', '8.1.0'), true);
  assert.equal(ok('^8.1', '8.5.14'), true);
  assert.equal(ok('^8.1', '9.0.0'), false);
  assert.equal(ok('^8.1', '8.0.30'), false);
  assert.equal(ok('^0.3', '0.3.9'), true);
  assert.equal(ok('^0.3', '0.4.0'), false);
  assert.equal(ok('^0.0.3', '0.0.3'), true);
  assert.equal(ok('^0.0.3', '0.0.4'), false);
  assert.equal(ok('^0', '0.9.0'), true);
  assert.equal(ok('^0', '1.0.0'), false);
});

test('tilde: ~ semantics', () => {
  assert.equal(ok('~7.4', '7.9.0'), true);       // ~7.4 = >=7.4 <8.0
  assert.equal(ok('~7.4', '8.0.0'), false);
  assert.equal(ok('~7.4.0', '7.4.33'), true);    // ~7.4.0 = >=7.4.0 <7.5.0
  assert.equal(ok('~7.4.0', '7.5.0'), false);
  assert.equal(ok('~8', '8.9.9'), true);
  assert.equal(ok('~8', '9.0.0'), false);
});

test('wildcards', () => {
  for (const c of ['*', 'x', '8.*', '8.x']) assert.equal(core.parseConstraint(c).ok, true, c);
  assert.equal(ok('*', '5.6.0'), true);
  assert.equal(ok('8.*', '8.4.1'), true);
  assert.equal(ok('8.*', '9.0.0'), false);
  assert.equal(ok('8.1.*', '8.1.34'), true);
  assert.equal(ok('8.1.*', '8.2.0'), false);
});

test('comparators, spaces and AND/OR', () => {
  assert.equal(ok('>=7.2', '8.5.0'), true);
  assert.equal(ok('>= 7.2', '7.1.9'), false);
  assert.equal(ok('>7.2', '7.2.0'), false);
  assert.equal(ok('>7.2', '7.2.1'), true);
  assert.equal(ok('<8.0', '7.4.33'), true);
  assert.equal(ok('<8.0', '8.0.0'), false);
  assert.equal(ok('<=8.0', '8.0.0'), true);
  assert.equal(ok('<=8.0', '8.0.1'), false);
  assert.equal(ok('>=7.2 <8.0', '7.9.0'), true);
  assert.equal(ok('>=7.2,<8.0', '8.0.0'), false);
  assert.equal(ok('>=7.2, <8.0', '7.4.0'), true);
  assert.equal(ok('^7.4 || ^8.1', '8.0.5'), false);
  assert.equal(ok('^7.4 || ^8.1', '8.2.0'), true);
  assert.equal(ok('^7.4|^8.1', '7.4.1'), true);
  assert.equal(ok('!=8.1.5', '8.1.5'), false);
  assert.equal(ok('!=8.1.5', '8.1.6'), true);
  assert.equal(ok('>=8.0 !=8.1.0', '8.1.0'), false);
});

test('bare version is an exact pin (Composer semantics)', () => {
  assert.equal(ok('7.4', '7.4.0'), true);
  assert.equal(ok('7.4', '7.4.33'), false);
  assert.equal(ok('=8.1.2', '8.1.2'), true);
});

test('hyphen ranges, partial upper bound is exclusive of the next step', () => {
  assert.equal(ok('7.2 - 8.1', '8.1.34'), true);
  assert.equal(ok('7.2 - 8.1', '8.2.0'), false);
  assert.equal(ok('7.2.0 - 8.1.5', '8.1.5'), true);
  assert.equal(ok('7.2.0 - 8.1.5', '8.1.6'), false);
  assert.equal(ok('7 - 8', '8.9.9'), true);
});

test('stability flags and pre-release suffixes parse with a warning', () => {
  const p = core.parseConstraint('^8.1@dev');
  assert.equal(p.ok, true);
  assert.equal(p.warnings.length, 1);
});

test('unreadable constraints are reported, never thrown or guessed', () => {
  for (const c of ['', 'foo', 'dev-master', '>=', '^', '~', '1.2.3.4.5', '>=7.2 ||', '|| >=7.2', '7.2 -', 'x.y', '8.1 as 7.4', '>=8.1.*.2']) {
    const p = core.parseConstraint(c);
    assert.equal(p.ok, false, JSON.stringify(c));
    assert.ok(p.error);
  }
  assert.equal(core.parseConstraint(null).ok, false);
  assert.equal(core.parseConstraint(42).ok, false);
  assert.equal(core.parseConstraint({}).ok, false);
});

test('hostile constraints: huge, nested and pathological strings stay fast and safe', () => {
  const t0 = Date.now();
  assert.equal(core.parseConstraint('^'.repeat(100000)).ok, false);
  assert.equal(core.parseConstraint('1'.repeat(100000)).ok, false);
  assert.equal(core.parseConstraint(Array(200).fill('^8.1').join(' || ')).ok, false);
  assert.equal(core.parseConstraint('>=' + '9'.repeat(30)).ok, false);
  assert.equal(core.parseConstraint('8.' + '-dev'.repeat(5000)).ok, false);
  assert.equal(core.parseConstraint('\u0000\u202e<script>').ok, false);
  assert.ok(Date.now() - t0 < 1000, 'must not hang');
  assert.doesNotMatch(core.parseConstraint('\u001b[31m<x>\u202e').text, /[\u001b\u202e]/);
});

test('classifyMinor: blocked / declared / open', () => {
  const c = (s, b) => core.classifyMinor(core.parseConstraint(s), b);
  assert.equal(c('>=7.2', '8.3'), 'open');            // open-ended: allowed, not proven
  assert.equal(c('*', '8.3'), 'open');
  assert.equal(c('^8.1', '8.3'), 'declared');
  assert.equal(c('~8.2.0 || ~8.3.0', '8.3'), 'declared');
  assert.equal(c('^7.4', '8.3'), 'blocked');
  assert.equal(c('<8.3', '8.3'), 'blocked');
  assert.equal(c('<=8.3.0', '8.3'), 'declared');       // allows 8.3.0 only
  assert.equal(c('>=7.2 <8 || >=8.1', '8.3'), 'open');
  assert.equal(c('>=7.2 <8 || ^8.1', '8.3'), 'declared');
  assert.equal(c('8.2.*', '8.3'), 'blocked');
});

test('allowedBranches lists branches in order', () => {
  assert.deepEqual(core.allowedBranches(core.parseConstraint('^7.4 || ^8.0')).slice(0, 4), ['7.4', '8.0', '8.1', '8.2']);
  assert.deepEqual(core.allowedBranches(core.parseConstraint('~8.2.0')), ['8.2']);
});

// ------------------------------------------------ comparison with Composer's own library
const expected = JSON.parse(readFileSync(join(here, 'fixtures', 'composer-expected.json'), 'utf8'));
// Known, documented differences from Composer.
const KNOWN_DIFF = new Set(['dev-master', '8.1 as 7.4', '8.1.0-beta1']);

function compareTable(table, label) {
  let checks = 0;
  for (const [c, row] of Object.entries(table)) {
    if (KNOWN_DIFF.has(c)) continue;
    const p = core.parseConstraint(c);
    const first = Object.values(row)[0];
    if (first === null) { assert.equal(p.ok, false, label + ': Composer rejects ' + JSON.stringify(c) + ' but we accept it'); continue; }
    assert.equal(p.ok, true, label + ': Composer accepts ' + JSON.stringify(c) + ' but we reject it: ' + p.error);
    for (const [v, want] of Object.entries(row)) { checks++; assert.equal(core.satisfies(p, v), want, label + ': ' + c + ' vs ' + v); }
  }
  return checks;
}

test('agrees with Composer ' + expected.generatedBy + ' on the stored table (' + Object.keys(expected.results).length + ' constraints)', () => {
  const n = compareTable(expected.results, 'stored');
  assert.ok(n > 3000, 'ran ' + n + ' checks');
});

test('every php constraint in the real fixtures is in the Composer table', () => {
  for (const c of corpus()) assert.ok(Object.hasOwn(expected.results, c), 'missing from tests/fixtures/composer-expected.json (run make compare): ' + c);
});

let composerPath = null;
try { composerPath = execFileSync('sh', ['-c', 'command -v composer'], { encoding: 'utf8' }).trim(); execFileSync('php', ['-v'], { stdio: 'ignore' }); } catch { composerPath = null; }
test('agrees with the installed composer, run live', { skip: composerPath ? false : 'composer or php not installed' }, () => {
  const tmp = mkdtempSync(join(tmpdir(), 'cmp-'));
  const phar = join(tmp, 'composer.phar');
  symlinkSync(realpathSync(composerPath), phar);
  const out = execFileSync('php', [join(here, '..', 'tools', 'composer-semver.php'), phar], { input: JSON.stringify({ constraints: corpus(), versions: VERSIONS }), encoding: 'utf8', maxBuffer: 1 << 26 });
  const n = compareTable(JSON.parse(out), 'live');
  assert.ok(n > 3000);
});
