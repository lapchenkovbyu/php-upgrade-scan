import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { readFileSync, readdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, '..');
const core = createRequire(import.meta.url)('../src/core.cjs');
const TODAY = '2026-12-18';
const scan = (json, lock, today = TODAY) => core.scan({ composerJson: json === null ? null : typeof json === 'string' ? json : JSON.stringify(json), composerLock: lock === null || lock === undefined ? null : typeof lock === 'string' ? lock : JSON.stringify(lock), today });
const pkg = (name, php, extra = {}) => ({ name, version: '1.0.0', require: php === null ? {} : { php }, ...extra });
const target = (r, b) => r.targets.find((t) => t.branch === b);

// ------------------------------------------------ support dates (php.net, verified 2026-12-18)
test('support dates match php.net', () => {
  const d = Object.fromEntries(core.BRANCHES.map((b) => [b.v, b]));
  assert.equal(d['8.2'].end, '2026-12-31');
  assert.equal(d['8.3'].end, '2027-12-31');
  assert.equal(d['8.4'].end, '2028-12-31');
  assert.equal(d['8.5'].end, '2029-12-31');
  assert.equal(d['8.1'].end, '2025-12-31');
  assert.equal(d['7.4'].end, '2022-11-28');
  assert.equal(d['5.6'].end, '2018-12-31');
});

test('branchStatus boundaries: 8.2 is supported on 31 Dec 2026 and end of life on 1 Jan 2027', () => {
  assert.equal(core.branchStatus('8.2', '2026-12-18').state, 'security');
  assert.equal(core.branchStatus('8.2', '2026-12-18').daysToSecurityEnd, 13);
  assert.equal(core.branchStatus('8.2', '2026-12-31').state, 'security');
  assert.equal(core.branchStatus('8.2', '2027-01-01').state, 'eol');
  assert.equal(core.branchStatus('8.4', '2026-12-18').state, 'active');
  assert.equal(core.branchStatus('8.4', '2027-01-01').state, 'security');
  assert.equal(core.branchStatus('8.3', '2026-12-18').endingSoon, false);
});

test('stale support data produces a warning', () => {
  assert.equal(scan({ require: { php: '^8' } }, null, '2027-02-01').warnings.some((w) => /may be out of date/.test(w)), false);
  assert.equal(scan({ require: { php: '^8' } }, null, '2027-06-01').warnings.some((w) => /may be out of date/.test(w)), true);
});

// ------------------------------------------------ verdicts
test('verdict: platform pin 8.2 is "ending soon" today and "eol" after 2026-12-31', () => {
  const j = { require: { php: '^8.2' }, config: { platform: { php: '8.2.20' } } };
  assert.equal(scan(j, { packages: [] }).verdict.level, 'ending-soon');
  assert.match(scan(j, { packages: [] }).verdict.text, /2026-12-31/);
  assert.equal(scan(j, { packages: [] }, '2027-01-02').verdict.level, 'eol');
});
test('verdict: platform 8.4 is supported', () => {
  assert.equal(scan({ require: { php: '^8.4' }, config: { platform: { php: '8.4.1' } } }, { packages: [] }).verdict.level, 'supported');
});
test('verdict: without a pin, the oldest allowed PHP is reported and labelled as such', () => {
  const r = scan({ require: { php: '>=7.2' } }, { packages: [pkg('a/a', '>=7.0')] });
  assert.equal(r.verdict.level, 'eol');
  assert.equal(r.verdict.basis, 'constraint');
  assert.match(r.verdict.text, /not necessarily the one your server runs/);
});
test('verdict: dependencies can raise the floor above the root constraint', () => {
  const r = scan({ require: { php: '>=7.2' } }, { packages: [pkg('a/a', '^8.3')] });
  assert.equal(r.dependencyWindow.lowest, '8.3');
  assert.equal(r.verdict.branch, '8.3');
  assert.equal(r.verdict.level, 'supported');
});
test('verdict: no php constraint anywhere is "unknown", not a guess', () => {
  const r = scan({ name: 'x/y', require: {} }, { packages: [] });
  assert.equal(r.verdict.level, 'unknown');
  assert.ok(r.warnings.some((w) => /no "php" requirement/.test(w)));
});

// ------------------------------------------------ open-ended means "allowed, not proven"
test('open-ended ">=7.2" is reported as allowed, not proven', () => {
  const r = scan({ require: { php: '>=7.2' } }, { packages: [pkg('a/a', '>=5.3.0')] });
  const t = target(r, '8.3');
  assert.equal(t.overall, 'open');
  assert.equal(t.root, 'open');
  assert.equal(t.counts.open, 1);
  const text = core.formatText(r);
  assert.match(text, /allowed, not proven/);
});
test('a bounded range that reaches the target is "declared"', () => {
  const r = scan({ require: { php: '^8.1' } }, { packages: [pkg('a/a', '^8.0')] });
  assert.equal(target(r, '8.3').overall, 'declared');
  assert.equal(target(r, '8.6').overall, 'declared');
});

// ------------------------------------------------ blockers
test('package constraints that exclude a target are blockers; dev blockers are separate', () => {
  const lock = { packages: [pkg('old/lib', '^7.4'), pkg('ok/lib', '>=7.4')], 'packages-dev': [pkg('dev/tool', '~8.0.0')] };
  const r = scan({ require: { php: '>=7.4' } }, lock);
  const t = target(r, '8.3');
  assert.equal(t.overall, 'blocked');
  assert.deepEqual(t.blockers.map((b) => b.name), ['old/lib']);
  assert.deepEqual(t.devBlockers.map((b) => b.name), ['dev/tool']);
  const only = scan({ require: { php: '>=7.4' } }, { packages: [pkg('ok/lib', '>=7.4')], 'packages-dev': [pkg('dev/tool', '~8.0.0')] });
  assert.equal(target(only, '8.3').overall, 'blocked-dev-only');
});
test('root constraint alone excluding a target is "root-only"', () => {
  const r = scan({ require: { php: '^8.1' } }, { packages: [pkg('a/a', '>=7.4')] });
  assert.equal(target(r, '8.3').overall, 'declared');
  const r2 = scan({ require: { php: '~8.1.0' } }, { packages: [pkg('a/a', '>=7.4')] });
  assert.equal(target(r2, '8.3').overall, 'root-only');
});
test('packages without a php constraint and unreadable ones are counted, not blocking', () => {
  const r = scan({ require: { php: '^8.1' } }, { packages: [pkg('n/n', null), pkg('u/u', 'dev-main')] });
  assert.equal(target(r, '8.3').counts.noConstraint, 1);
  assert.equal(target(r, '8.3').counts.unreadable, 1);
  assert.equal(target(r, '8.3').overall, 'declared');
  assert.equal(r.packagesWithoutPhpConstraint, 1);
});

// ------------------------------------------------ abandoned, extensions, frameworks
test('abandoned: true, string replacement and false', () => {
  const r = scan({ require: { php: '^8.1' } }, { packages: [pkg('a/one', '^8', { abandoned: true }), pkg('a/two', '^8', { abandoned: 'b/new' }), pkg('a/three', '^8', { abandoned: false })] });
  assert.equal(r.abandonedTotal, 2);
  assert.deepEqual(r.abandoned.map((a) => [a.name, a.replacement]), [['a/one', null], ['a/two', 'b/new']]);
  assert.ok(r.flags.some((f) => /2 abandoned packages/.test(f)));
});
test('extensions: collected from root, platform and packages; 8.4-unbundled ones are flagged', () => {
  const r = scan({ require: { php: '^8.1', 'ext-imap': '*', 'ext-json': '*' }, 'require-dev': { 'ext-xdebug': '*' }, config: { platform: { 'ext-oci8': '2.2' } } }, { packages: [{ name: 'p/q', require: { php: '^8', 'ext-mbstring': '*', 'ext-IMAP': '*' } }] });
  const names = r.extensions.map((e) => e.name);
  assert.deepEqual(names, ['ext-imap', 'ext-json', 'ext-mbstring', 'ext-oci8', 'ext-xdebug']);
  assert.ok(r.extensions.find((e) => e.name === 'ext-imap').note);
  assert.equal(r.extensions.find((e) => e.name === 'ext-imap').count, 2);
  assert.equal(r.extensions.find((e) => e.name === 'ext-json').note, null);
  assert.ok(r.flags.some((f) => /ext-imap, ext-oci8/.test(f)));
});
test('framework detection', () => {
  const fw = (reqs, extra = {}, lockPkgs = []) => scan({ require: { php: '^8.1', ...reqs }, ...extra }, { packages: lockPkgs }).frameworks.map((f) => f.name);
  assert.deepEqual(fw({ 'laravel/framework': '^10' }), ['Laravel']);
  assert.deepEqual(fw({ 'symfony/framework-bundle': '^6' }), ['Symfony']);
  assert.deepEqual(fw({ 'codeigniter4/framework': '^4' }), ['CodeIgniter']);
  assert.deepEqual(fw({ 'yiisoft/yii2': '~2.0' }), ['Yii']);
  assert.deepEqual(fw({ 'laminas/laminas-mvc': '^3' }), ['Laminas']);
  assert.deepEqual(fw({ 'wpackagist-plugin/akismet': '*' }), ['WordPress-related']);
  assert.deepEqual(fw({ 'roots/wordpress': '*' }), ['WordPress-related']);
  assert.deepEqual(fw({}, { type: 'wordpress-plugin' }), ['WordPress-related']);
  assert.deepEqual(fw({ 'monolog/monolog': '^3' }), []);
  assert.deepEqual(fw({ 'LARAVEL/Framework': '^10' }), ['Laravel']);
  // from the lock only (transitive)
  const r = scan({ require: { php: '^8.1' } }, { packages: [{ name: 'laravel/framework', version: 'v10.48.0', require: { php: '^8.1' } }] });
  assert.equal(r.frameworks[0].version, 'v10.48.0');
  assert.equal(r.frameworks[0].requiresPhp, '^8.1');
});

// ------------------------------------------------ missing and malformed input
test('errors: nothing provided', () => {
  const r = scan(null, null);
  assert.equal(r.ok, false);
  assert.match(r.errors[0], /Neither composer.json nor composer.lock/);
});
test('errors: malformed JSON in either file, empty files, wrong shapes', () => {
  assert.match(scan('{nope', null).errors[0], /composer.json is not valid JSON/);
  assert.match(scan('{"require":{}}', '{"packages": [').errors[0], /composer.lock is not valid JSON/);
  assert.match(scan('', null).errors[0], /empty/);
  assert.match(scan('   \n', null).errors[0], /empty/);
  assert.match(scan('[]', null).errors[0], /JSON object/);
  assert.match(scan('null', null).errors[0], /JSON object/);
  assert.match(scan('"text"', null).errors[0], /JSON object/);
  assert.match(scan('{}', '{"hello":1}').errors[0], /does not look like a Composer lock/);
  assert.match(scan('{}', '{"packages":{}}').errors[0], /does not look like a Composer lock/);
  assert.match(scan('{}', '{"packages":[],"packages-dev":5}').errors[0], /packages-dev/);
  assert.equal(scan('{}', '{"packages":[]}').ok, true);
});
test('errors: both files bad gives both messages', () => {
  const r = scan('{x', '{y');
  assert.equal(r.errors.length, 2);
});
test('missing composer.lock still scans composer.json and warns', () => {
  const r = scan({ require: { php: '^8.2' } }, null);
  assert.equal(r.ok, true);
  assert.ok(r.warnings.some((w) => /composer.lock was not provided/.test(w)));
  assert.ok(r.flags.some((f) => /No composer.lock/.test(f)));
});
test('missing composer.json still scans the lock and warns', () => {
  const r = scan(null, { packages: [pkg('a/a', '^7.4')], platform: { php: '>=7.4' } });
  assert.equal(r.ok, true);
  assert.equal(r.root.constraint, '>=7.4');
  assert.ok(r.warnings.some((w) => /composer.json was not provided/.test(w)));
});
test('BOM and odd value types do not crash', () => {
  assert.equal(scan('\ufeff{"require":{"php":"^8.1"}}', null).ok, true);
  const r = scan({ require: { php: 8.1 }, config: { platform: { php: 8.1 } } }, { packages: [1, null, 'x', { name: 5 }, { name: 'a/a', require: 'oops' }, { name: 'b/b', require: { php: ['^8'] } }] });
  assert.equal(r.ok, true);
  assert.ok(r.warnings.length >= 2);
});
test('oversize input is refused, not parsed', () => {
  const big = ' '.repeat(core.MAX_INPUT_BYTES + 1);
  assert.match(scan(big, null).errors[0], /larger than/);
});
test('invalid "today" is an error', () => {
  assert.equal(scan({ require: { php: '^8' } }, null, '2026-13-40').ok, false);
  assert.equal(scan({ require: { php: '^8' } }, null, 'yesterday').ok, false);
});

// ------------------------------------------------ hostile input
test('hostile names and constraints never reach the report as markup or control characters', () => {
  const evil = '<img src=x onerror=alert(1)>/\u001b[2J\u202epwn\u0007';
  const lock = { packages: [pkg(evil, '^7.4', { version: '<script>1</script>\u001b[31m', abandoned: '\u202e<b>x</b>' }), { name: '__proto__', require: { php: '^7' } }, { name: 'constructor', require: { php: '^7' } }] };
  const r = scan({ name: evil, type: '\u001b]0;title\u0007', require: { php: '^7.4', 'ext-\u001b[0m': '*' } }, lock);
  assert.equal(r.ok, true);
  const json = JSON.stringify(r);
  assert.doesNotMatch(json, /[\u0000-\u0008\u000b-\u001f\u007f\u202a-\u202e]/); // JSON escapes would show as \\u00..; raw would be the literal characters
  assert.doesNotMatch(JSON.stringify(r).replace(/\\\\/g, ''), /\\u00(0[0-8b-f]|1[0-9a-f])/);
  assert.doesNotMatch(core.formatText(r), /[\u0000-\u0008\u000b-\u001f\u007f\u202a-\u202e]/);
  assert.equal(Object.getPrototypeOf(r.root) === Object.prototype, true);
  assert.equal({}.polluted, undefined);
  // markup is passed through as inert text (front ends use textContent); it is not interpreted
  assert.ok(r.targets[0].blockers.some((b) => b.name.includes('<img')));
});
test('very long names are truncated', () => {
  const r = scan({ require: { php: '^8' } }, { packages: [pkg('x'.repeat(100000) + '/y', '^7')] });
  assert.ok(r.targets[0].blockers[0].name.length < 300);
});
test('prototype pollution payloads in JSON do not leak', () => {
  scan('{"__proto__":{"polluted":true},"require":{"php":"^8","__proto__":"x"},"config":{"platform":{"__proto__":{"php":"5.0"}}}}', '{"packages":[{"name":"a/b","__proto__":{"polluted":true},"require":{"php":"^8"}}]}');
  assert.equal({}.polluted, undefined);
});
test('huge package lists do not blow up output size', () => {
  const packages = Array.from({ length: 5000 }, (_, i) => pkg('v/p' + i, '^7.4'));
  const r = scan({ require: { php: '>=7.4' } }, { packages });
  assert.equal(target(r, '8.3').blockersTotal, 5000);
  assert.ok(target(r, '8.3').blockers.length <= 200);
  assert.ok(JSON.stringify(r).length < 600000);
});

// ------------------------------------------------ the page and core have no network code
test('core and page contain no network or dynamic-code APIs', () => {
  const files = [join(root, 'src/core.cjs'), join(root, 'web/scan.template.html'), join(root, 'docs/index.html')];
  for (const f of files) {
    const s = readFileSync(f, 'utf8');
    for (const bad of [/\bfetch\s*\(/, /XMLHttpRequest/, /\bWebSocket\b/, /sendBeacon/, /\bEventSource\b/, /\bimport\s*\(/, /\beval\s*\(/, /new Function/, /\.innerHTML\s*=/, /insertAdjacentHTML/, /document\.write/, /<link\b/i, /<iframe/i, /\bsrc\s*=\s*["']?https?:/i, /<(?!a\s)[a-z]+\s[^>]*\bhref\s*=\s*["']https?:/i]) {
      assert.doesNotMatch(s, bad, f + ' matches ' + bad);
    }
  }
  assert.match(readFileSync(join(root, 'docs/index.html'), 'utf8'), /connect-src 'none'/);
});
test('docs/index.html is in sync with src/core.cjs and the template', () => {
  const r = spawnSync(process.execPath, [join(root, 'bin/build-page.mjs'), '--check'], { encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
});

// ------------------------------------------------ real public files (data only, never executed)
const realDir = join(here, 'fixtures', 'real');
const reals = readdirSync(realDir, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name);
const load = (n) => ({ json: readFileSync(join(realDir, n, 'composer.json'), 'utf8'), lock: readFileSync(join(realDir, n, 'composer.lock'), 'utf8') });

test('there are several real fixtures', () => assert.ok(reals.length >= 4, String(reals)));
for (const n of reals) {
  test('real pair ' + n + ': scans, with consistent counts', () => {
    const { json, lock } = load(n);
    const r = scan(json, lock);
    assert.equal(r.ok, true, JSON.stringify(r.errors));
    const lk = JSON.parse(lock);
    assert.equal(r.input.packages, lk.packages.length);
    assert.equal(r.input.devPackages, (lk['packages-dev'] || []).length);
    for (const t of r.targets) {
      const c = t.counts;
      assert.equal(c.declared + c.open + c.blocked + c.noConstraint + c.unreadable, r.input.packages + r.input.devPackages);
      assert.equal(c.blocked, t.blockersTotal + t.devBlockersTotal);
    }
    assert.ok(core.formatText(r).includes('What this scan cannot see'));
  });
}
test('real: symfony-demo needs 8.4 so 8.3 is blocked, framework Symfony', () => {
  const { json, lock } = load('symfony_symfony-demo');
  const r = scan(json, lock);
  assert.equal(target(r, '8.3').overall, 'blocked');
  assert.ok(target(r, '8.3').blockersTotal > 50);
  assert.equal(target(r, '8.4').overall, 'open'); // root ">=8.4.1" is open-ended
  assert.equal(r.frameworks[0].name, 'Symfony');
  assert.equal(r.verdict.level, 'supported');
});
test('real: koel is Laravel; composer/composer pins an old platform and is flagged end of life', () => {
  const k = load('koel_koel');
  assert.equal(scan(k.json, k.lock).frameworks[0].name, 'Laravel');
  const c = load('composer_composer');
  const r = scan(c.json, c.lock);
  assert.equal(r.verdict.level, 'eol');
  assert.equal(r.root.platformPhp, '7.2.5');
  assert.equal(r.frameworks.length, 0);
});

// ------------------------------------------------ CLI
const cli = (args) => spawnSync(process.execPath, [join(root, 'bin/scan.mjs'), ...args], { encoding: 'utf8' });
test('CLI text and --json on a real pair', () => {
  const dir = join(realDir, 'phpmyadmin_phpmyadmin');
  const t = cli([dir, '--today', TODAY]);
  assert.equal(t.status, 0);
  assert.match(t.stdout, /VERDICT/);
  const j = cli([dir, '--json', '--today', TODAY]);
  assert.equal(j.status, 0);
  const o = JSON.parse(j.stdout);
  assert.equal(o.ok, true);
  assert.equal(o.today, TODAY);
});
test('CLI accepts a path to composer.lock', () => {
  assert.equal(cli([join(realDir, 'koel_koel', 'composer.lock'), '--today', TODAY]).status, 0);
});
test('CLI errors: usage, missing dir, empty dir, bad json, bad date', () => {
  assert.equal(cli([]).status, 2);
  assert.equal(cli(['--bogus', 'x']).status, 2);
  assert.match(cli(['/no/such/dir']).stderr, /No such directory/);
  const empty = mkdtempSync(join(tmpdir(), 'empty-'));
  const e = cli([empty]);
  assert.equal(e.status, 2);
  assert.match(e.stdout, /No composer.json or composer.lock found/);
  const bad = mkdtempSync(join(tmpdir(), 'bad-'));
  writeFileSync(join(bad, 'composer.json'), '{oops');
  const b = cli([bad, '--json']);
  assert.equal(b.status, 2);
  assert.equal(JSON.parse(b.stdout).ok, false);
  assert.equal(cli([realDir, '--today', 'nope']).status, 2);
});
test('CLI output has no terminal escape sequences from hostile package names', () => {
  const d = mkdtempSync(join(tmpdir(), 'evil-'));
  writeFileSync(join(d, 'composer.json'), JSON.stringify({ require: { php: '>=7.4' } }));
  writeFileSync(join(d, 'composer.lock'), JSON.stringify({ packages: [pkg('evil/\u001b[2Jwipe\u202e', '^7.4', { version: '\u001b]0;x\u0007' })] }));
  const r = cli([d, '--today', TODAY]);
  assert.equal(r.status, 0);
  assert.doesNotMatch(r.stdout, /[\u001b\u0007\u202e]/);
});
