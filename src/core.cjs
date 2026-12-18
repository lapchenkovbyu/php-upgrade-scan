/*
 * PHP upgrade readiness scan: shared core.
 * No dependencies, no I/O, no network. Used by bin/scan.mjs (Node) and inlined
 * into docs/index.html by bin/build-page.mjs (browser).
 *
 * It reads composer.json / composer.lock TEXT and returns a plain report object.
 * It never sees application source code, and says so in report.limits.
 */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.PhpScan = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  // ---------------------------------------------------------------- data
  // Verified 2026-12-18 on https://www.php.net/supported-versions.php (8.2-8.6)
  // and https://www.php.net/eol.php (older branches).
  // activeEnd = end of active (bugfix) support; end = end of security support (EOL after this date).
  const DATA_AS_OF = '2026-12-18';
  const DATA_SOURCES = ['https://www.php.net/supported-versions.php', 'https://www.php.net/eol.php'];
  const BRANCHES = [
    ['5.0', null, '2005-09-05'], ['5.1', null, '2006-08-24'], ['5.2', null, '2011-01-06'],
    ['5.3', null, '2014-08-14'], ['5.4', null, '2015-09-03'], ['5.5', null, '2016-07-21'],
    ['5.6', null, '2018-12-31'], ['7.0', null, '2019-01-10'], ['7.1', null, '2019-12-01'],
    ['7.2', null, '2020-11-30'], ['7.3', null, '2021-12-06'], ['7.4', null, '2022-11-28'],
    ['8.0', null, '2023-11-26'], ['8.1', null, '2025-12-31'],
    ['8.2', '2024-12-31', '2026-12-31'], ['8.3', '2025-12-31', '2027-12-31'],
    ['8.4', '2026-12-31', '2028-12-31'], ['8.5', '2027-12-31', '2029-12-31'],
    ['8.6', '2028-12-31', '2030-12-31'],
  ].map(([v, activeEnd, end]) => ({ v, activeEnd, end }));
  const BRANCH_MAP = new Map(BRANCHES.map((b) => [b.v, b]));
  const TARGETS = ['8.3', '8.4', '8.5', '8.6'];
  const ENDING_SOON_DAYS = 90;

  // Verified on https://www.php.net/manual/en/migration84.removed-extensions.php
  const EXT_NOTES = {
    'ext-imap': { since: '8.4', note: 'moved to PECL in PHP 8.4; not in the PHP distribution any more' },
    'ext-oci8': { since: '8.4', note: 'moved to PECL in PHP 8.4; not in the PHP distribution any more' },
    'ext-pdo_oci': { since: '8.4', note: 'moved to PECL in PHP 8.4; not in the PHP distribution any more' },
    'ext-pspell': { since: '8.4', note: 'moved to PECL in PHP 8.4; not in the PHP distribution any more' },
  };

  const LIMITS = [
    'The scan reads only composer.json and composer.lock. It never sees your application code, so it cannot find removed functions, changed behaviour, deprecated syntax or custom code that breaks on a newer PHP.',
    'It cannot see which PHP version or extensions your server actually runs. config.platform is only what Composer resolves against.',
    'Constraints show what authors allow, not what has been tested. "Allowed, not proven" means exactly that.',
    'It does not run Composer, query Packagist or check security advisories. Run "composer audit" locally for advisories.',
    'composer.lock may be older than what is deployed. Framework support dates (Laravel, Symfony and so on) are not included.',
    'This is not a quote and not a guarantee that an upgrade will work.',
  ];

  const MAX_INPUT_BYTES = 30 * 1024 * 1024;
  const MAX_CONSTRAINT_LEN = 500;
  const MAX_NAME_LEN = 200;
  const MAX_LIST = 200; // items kept per list in the report

  // ---------------------------------------------------------------- helpers
  /** Make untrusted text safe to print: strip control, bidi and format characters, cap the length. */
  function clean(value, max) {
    let s = typeof value === 'string' ? value : value == null ? '' : String(value);
    s = s.replace(/[\u0000-\u001f\u007f-\u009f\u00ad\u200b-\u200f\u2028-\u202e\u2060-\u206f\ufeff\ufff9-\ufffb]/g, '?');
    const cap = max || MAX_NAME_LEN;
    if (s.length > cap) s = s.slice(0, cap) + '...';
    return s;
  }
  const isObj = (x) => x !== null && typeof x === 'object' && !Array.isArray(x);
  const own = (o, k) => Object.prototype.hasOwnProperty.call(o, k);

  function parseDate(s) {
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s);
    if (!m) throw new Error('Invalid date "' + clean(s, 20) + '", expected YYYY-MM-DD');
    const t = Date.UTC(+m[1], +m[2] - 1, +m[3]);
    if (Number.isNaN(t) || new Date(t).getUTCDate() !== +m[3]) throw new Error('Invalid date "' + clean(s, 20) + '"');
    return t;
  }
  const daysBetween = (fromStr, toStr) => Math.round((parseDate(toStr) - parseDate(fromStr)) / 86400000);

  // ---------------------------------------------------------------- Composer constraint semantics
  // Versions are 4-number tuples [major, minor, patch, build]. A constraint becomes a UNION of
  // intervals { lo, loInc, hi, hiInc } with null = unbounded. Stability flags and pre-release
  // suffixes are ignored (php constraints almost never use them); a warning is returned.
  const VERSION_RE = /^[vV]?(\d+)(?:\.(\d+|[xX*]))?(?:\.(\d+|[xX*]))?(?:\.(\d+|[xX*]))?((?:[-_.]?(?:dev|alpha|beta|rc|a|b|patch|p|pl|stable)[.-]?\d*)*)(?:\+[0-9A-Za-z.-]*)?$/i;

  function parseVersionToken(tok) {
    if (tok.length > 64) return null;
    const m = VERSION_RE.exec(tok);
    if (!m) return null;
    const nums = [];
    let wild = false;
    for (let i = 1; i <= 4; i++) {
      const p = m[i];
      if (p === undefined) break;
      if (/^[xX*]$/.test(p)) { wild = true; if (m.slice(i + 1, 5).some((q) => q !== undefined && !/^[xX*]$/.test(q))) return null; break; }
      if (p.length > 9) return null; // absurd component
      nums.push(parseInt(p, 10));
    }
    return { nums, wild, suffix: !!m[5] };
  }
  const pad = (nums) => [nums[0] || 0, nums[1] || 0, nums[2] || 0, nums[3] || 0];
  function cmp(a, b) {
    for (let i = 0; i < 4; i++) if (a[i] !== b[i]) return a[i] < b[i] ? -1 : 1;
    return 0;
  }
  const ANY = () => [{ lo: null, loInc: false, hi: null, hiInc: false }];
  const mk = (lo, loInc, hi, hiInc) => ({ lo, loInc, hi, hiInc });

  function intersect(a, b) {
    let lo, loInc;
    if (a.lo === null) { lo = b.lo; loInc = b.loInc; }
    else if (b.lo === null) { lo = a.lo; loInc = a.loInc; }
    else { const c = cmp(a.lo, b.lo); lo = c >= 0 ? a.lo : b.lo; loInc = c === 0 ? a.loInc && b.loInc : c > 0 ? a.loInc : b.loInc; }
    let hi, hiInc;
    if (a.hi === null) { hi = b.hi; hiInc = b.hiInc; }
    else if (b.hi === null) { hi = a.hi; hiInc = a.hiInc; }
    else { const c = cmp(a.hi, b.hi); hi = c <= 0 ? a.hi : b.hi; hiInc = c === 0 ? a.hiInc && b.hiInc : c < 0 ? a.hiInc : b.hiInc; }
    if (lo !== null && hi !== null) {
      const c = cmp(lo, hi);
      if (c > 0 || (c === 0 && !(loInc && hiInc))) return null;
    }
    return { lo, loInc, hi, hiInc };
  }
  function andSets(A, B) {
    const out = [];
    for (const a of A) for (const b of B) { const r = intersect(a, b); if (r) out.push(r); }
    return out;
  }
  function inInterval(iv, v) {
    if (iv.lo !== null) { const c = cmp(v, iv.lo); if (c < 0 || (c === 0 && !iv.loInc)) return false; }
    if (iv.hi !== null) { const c = cmp(v, iv.hi); if (c > 0 || (c === 0 && !iv.hiInc)) return false; }
    return true;
  }

  const bump = (nums, pos) => { // increment component at pos (1-based), zero the rest
    const t = pad(nums); t[pos - 1] += 1; for (let i = pos; i < 4; i++) t[i] = 0; return t;
  };

  /** Parse one AND-free token such as "^8.1", "~7.4.0", ">=7.2", "8.*", "!=8.1.2". Throws Error on unsupported input. */
  function parseSimple(tok, flags) {
    let m;
    if (tok === '*' || /^[xX]$/.test(tok)) return ANY();
    if ((m = /^(>=|<=|==|!=|<>|>|<|=)(.+)$/.exec(tok))) {
      const op = m[1];
      const v = parseVersionToken(m[2]);
      if (!v) throw new Error('unreadable version "' + clean(m[2], 40) + '"');
      if (v.suffix) flags.suffix = true;
      if (v.wild) {
        // Composer accepts e.g. ">=8.1.*" (wildcard treated as the lower edge) and rejects the rest in practice.
        if (op === '>=' || op === '>') return [mk(pad(v.nums), op === '>=', null, false)];
        if (op === '<' || op === '<=') return op === '<' ? [mk(null, false, pad(v.nums), false)] : [mk(null, false, bump(v.nums, Math.max(1, v.nums.length)), false)];
        throw new Error('operator "' + op + '" with a wildcard is not supported');
      }
      const t = pad(v.nums);
      switch (op) {
        case '>=': return [mk(t, true, null, false)];
        case '>': return [mk(t, false, null, false)];
        case '<=': return [mk(null, false, t, true)];
        case '<': return [mk(null, false, t, false)];
        case '!=': case '<>': return [mk(null, false, t, false), mk(t, false, null, false)];
        default: return [mk(t, true, t, true)]; // "=" and "=="
      }
    }
    if (tok[0] === '^') {
      const v = parseVersionToken(tok.slice(1));
      if (!v || v.wild) throw new Error('unreadable caret constraint "' + clean(tok, 40) + '"');
      if (v.suffix) flags.suffix = true;
      const n = v.nums; // Composer: position of the first non-zero part decides the upper bound
      const pos = n[0] !== 0 || n.length < 2 ? 1 : n[1] !== 0 || n.length < 3 ? 2 : 3;
      return [mk(pad(n), true, bump(n, pos), false)];
    }
    if (tok[0] === '~') {
      const v = parseVersionToken(tok.slice(1));
      if (!v || v.wild) throw new Error('unreadable tilde constraint "' + clean(tok, 40) + '"');
      if (v.suffix) flags.suffix = true;
      const n = v.nums;
      return [mk(pad(n), true, bump(n, Math.max(1, n.length - 1)), false)];
    }
    const v = parseVersionToken(tok);
    if (!v) throw new Error('unreadable version "' + clean(tok, 40) + '"');
    if (v.suffix) flags.suffix = true;
    if (v.wild) {
      if (v.nums.length === 0) return ANY();
      return [mk(pad(v.nums), true, bump(v.nums, v.nums.length), false)];
    }
    const t = pad(v.nums);
    return [mk(t, true, t, true)]; // bare "8.1" means exactly 8.1.0.0 in Composer
  }

  function parseHyphen(a, b, flags) {
    const lo = parseVersionToken(a), hi = parseVersionToken(b);
    if (!lo || !hi) throw new Error('unreadable hyphen range');
    if (lo.suffix || hi.suffix) flags.suffix = true;
    const loT = pad(lo.nums);
    const partial = hi.wild || hi.nums.length < 3;
    if (partial) {
      if (hi.nums.length === 0) return [mk(loT, true, null, false)];
      return [mk(loT, true, bump(hi.nums, hi.nums.length), false)];
    }
    return [mk(loT, true, pad(hi.nums), true)];
  }

  /**
   * parseConstraint("^7.4 || ^8.0") -> { ok, intervals, text, warnings, error }
   */
  function parseConstraint(input) {
    const res = { ok: false, intervals: [], text: typeof input === 'string' ? clean(input, MAX_CONSTRAINT_LEN) : '', warnings: [], error: null };
    if (typeof input !== 'string') { res.error = 'constraint is not a string'; return res; }
    if (input.length > MAX_CONSTRAINT_LEN) { res.error = 'constraint is longer than ' + MAX_CONSTRAINT_LEN + ' characters'; return res; }
    const flags = { suffix: false };
    try {
      let s = input.trim().replace(/@(dev|alpha|beta|rc|stable)\b/gi, () => { flags.suffix = true; return ''; });
      if (s === '') throw new Error('empty constraint');
      if (/\sas\s/.test(s)) throw new Error('inline alias ("as") is not supported');
      const branches = s.split(/\s*\|\|?\s*/);
      if (branches.length > 50) throw new Error('too many alternatives');
      let union = [];
      for (const br of branches) {
        const b = br.trim();
        if (b === '') throw new Error('empty alternative');
        let set;
        const hy = /^(\S+)\s+-\s+(\S+)$/.exec(b);
        if (hy) set = parseHyphen(hy[1], hy[2], flags);
        else {
          const toks = b.replace(/(>=|<=|==|!=|<>|[<>=~^!])\s+/g, '$1').split(/[\s,]+/).filter(Boolean);
          if (toks.length === 0 || toks.length > 20) throw new Error('unreadable alternative');
          set = ANY();
          for (const t of toks) set = andSets(set, parseSimple(t, flags));
        }
        union = union.concat(set);
      }
      res.intervals = union;
      res.ok = true;
      if (flags.suffix) res.warnings.push('stability flags or pre-release suffixes were ignored');
    } catch (e) {
      res.error = clean(e.message, 120);
    }
    return res;
  }

  function parseVersion(str) {
    const v = typeof str === 'string' ? parseVersionToken(str) : null;
    return v && !v.wild ? pad(v.nums) : null;
  }
  /** Does constraint allow this exact version? e.g. satisfies("^8.1", "8.3.5") */
  function satisfies(constraint, version) {
    const c = typeof constraint === 'string' ? parseConstraint(constraint) : constraint;
    const v = parseVersion(version);
    if (!c.ok) throw new Error('cannot parse constraint: ' + c.error);
    if (!v) throw new Error('cannot parse version');
    return c.intervals.some((iv) => inInterval(iv, v));
  }

  /**
   * How does a parsed constraint treat a PHP minor branch such as "8.3"?
   *   blocked  : no version of 8.3.x is allowed
   *   declared : allowed, and the matching range has an upper bound that reaches into 8.3 (author named a range)
   *   open     : allowed only through an open-ended range (">=7.2"): allowed, not proven
   */
  function classifyMinor(parsed, branch) {
    const [maj, min] = branch.split('.').map(Number);
    const range = mk([maj, min, 0, 0], true, [maj, min + 1, 0, 0], false);
    let any = false, bounded = false;
    for (const iv of parsed.intervals) {
      if (intersect(iv, range)) { any = true; if (iv.hi !== null) bounded = true; }
    }
    return !any ? 'blocked' : bounded ? 'declared' : 'open';
  }
  function allowedBranches(parsed) {
    return BRANCHES.filter((b) => classifyMinor(parsed, b.v) !== 'blocked').map((b) => b.v);
  }

  // ---------------------------------------------------------------- support status
  function branchStatus(branch, today) {
    const b = BRANCH_MAP.get(branch);
    if (!b) return null;
    const daysToEnd = daysBetween(today, b.end);
    let state;
    if (daysToEnd < 0) state = 'eol';
    else if (b.activeEnd && daysBetween(today, b.activeEnd) >= 0) state = 'active';
    else state = 'security';
    return {
      branch, state, securityEnds: b.end, activeEnds: b.activeEnd, daysToSecurityEnd: daysToEnd,
      endingSoon: state !== 'eol' && daysToEnd <= ENDING_SOON_DAYS,
    };
  }
  const label = { eol: 'end of life', security: 'security fixes only', active: 'actively supported' };

  // ---------------------------------------------------------------- input handling
  function parseJsonText(text, name) {
    if (typeof text !== 'string') throw new Error(name + ': no content');
    if (text.length > MAX_INPUT_BYTES) throw new Error(name + ' is larger than ' + MAX_INPUT_BYTES / 1048576 + ' MB; refusing to read it');
    const t = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
    if (t.trim() === '') throw new Error(name + ' is empty');
    let data;
    try { data = JSON.parse(t); } catch (e) { throw new Error(name + ' is not valid JSON: ' + clean(e.message, 160)); }
    if (!isObj(data)) throw new Error(name + ' must contain a JSON object at the top level');
    return data;
  }

  const FRAMEWORKS = [
    { name: 'Laravel', pkgs: ['laravel/framework', 'laravel/lumen-framework'] },
    { name: 'Symfony', pkgs: ['symfony/framework-bundle', 'symfony/symfony'] },
    { name: 'CodeIgniter', pkgs: ['codeigniter4/framework', 'codeigniter/framework'] },
    { name: 'Yii', pkgs: ['yiisoft/yii2', 'yiisoft/yii', 'yiisoft/yii2-framework', 'yiisoft/yii-web'] },
    { name: 'Laminas', pkgs: ['laminas/laminas-mvc', 'laminas/laminas-mezzio', 'mezzio/mezzio', 'laminas/laminas-component-installer', 'zendframework/zend-mvc', 'zendframework/zendframework', 'zendframework/zend-expressive'] },
    { name: 'WordPress-related', pkgs: ['johnpbloch/wordpress', 'johnpbloch/wordpress-core', 'roots/wordpress', 'roots/wordpress-no-content', 'roots/bedrock', 'wp-cli/wp-cli'], prefixes: ['wpackagist-plugin/', 'wpackagist-theme/'] },
  ];
  const OTHERS = [
    ['CakePHP', 'cakephp/cakephp'], ['Slim', 'slim/slim'], ['Drupal', 'drupal/core'], ['Magento', 'magento/product-community-edition'],
    ['PrestaShop', 'prestashop/prestashop'], ['Phalcon', 'phalcon/cphalcon'],
  ];

  function detectFrameworks(rootType, names, lockVersions, lockPhp) {
    const found = [];
    const has = (n) => names.has(n);
    for (const f of FRAMEWORKS) {
      let hit = f.pkgs.find(has);
      if (!hit && f.prefixes) hit = [...names].find((n) => f.prefixes.some((p) => n.startsWith(p)));
      if (!hit && f.name === 'WordPress-related' && /^wordpress-/.test(rootType || '')) hit = 'type:' + rootType;
      if (hit) found.push({ name: f.name, via: clean(hit), version: lockVersions.get(hit) || null, requiresPhp: lockPhp.get(hit) || null, family: 'framework' });
    }
    for (const [name, pkg] of OTHERS) if (has(pkg)) found.push({ name, via: pkg, version: lockVersions.get(pkg) || null, requiresPhp: lockPhp.get(pkg) || null, family: 'other' });
    return found;
  }

  // ---------------------------------------------------------------- the scan
  /**
   * scan({ composerJson: string|null, composerLock: string|null, today: 'YYYY-MM-DD' })
   * Returns { ok:false, errors:[...] } for unusable input, otherwise a full report.
   */
  function scan(input) {
    const today = input && input.today;
    const report = { schema: 1, ok: false, today, dataAsOf: DATA_AS_OF, dataSources: DATA_SOURCES, errors: [], warnings: [], limits: LIMITS };
    if (typeof today !== 'string') { report.errors.push('internal: "today" date missing'); return report; }
    try { parseDate(today); } catch (e) { report.errors.push(e.message); return report; }

    let json = null, lock = null;
    const hasJson = input.composerJson !== undefined && input.composerJson !== null;
    const hasLock = input.composerLock !== undefined && input.composerLock !== null;
    if (!hasJson && !hasLock) { report.errors.push('Neither composer.json nor composer.lock was provided.'); return report; }
    if (hasJson) { try { json = parseJsonText(input.composerJson, 'composer.json'); } catch (e) { report.errors.push(e.message); } }
    if (hasLock) {
      try {
        lock = parseJsonText(input.composerLock, 'composer.lock');
        if (!Array.isArray(lock.packages)) throw new Error('composer.lock has no "packages" list; this does not look like a Composer lock file');
        if (own(lock, 'packages-dev') && lock['packages-dev'] !== null && !Array.isArray(lock['packages-dev'])) throw new Error('composer.lock "packages-dev" is not a list');
      } catch (e) { report.errors.push(e.message); lock = null; }
    }
    if (report.errors.length) return report;
    if (daysBetween(DATA_AS_OF, today) > 120) report.warnings.push('The PHP support dates in this scan were checked on ' + DATA_AS_OF + ' and may be out of date. Check https://www.php.net/supported-versions.php.');
    if (!hasJson) report.warnings.push('composer.json was not provided: the root PHP constraint is unknown, only the lock file is analysed.');
    if (!hasLock) report.warnings.push('composer.lock was not provided: dependencies are not checked, only the root constraint. A lock file is needed for a useful result.');

    const rootRequire = json && isObj(json.require) ? json.require : {};
    const rootRequireDev = json && isObj(json['require-dev']) ? json['require-dev'] : {};
    const config = json && isObj(json.config) ? json.config : {};
    const platform = isObj(config.platform) ? config.platform : {};
    if (json && json.require !== undefined && !isObj(json.require)) report.warnings.push('composer.json "require" is not an object and was ignored.');

    // ---- root PHP constraint
    const rootConstraintRaw = own(rootRequire, 'php') ? rootRequire.php : own(rootRequire, 'php-64bit') ? rootRequire['php-64bit'] : null;
    const root = { constraint: null, parsed: null, readable: null, platformPhp: null, platformPhpReadable: null, allowedBranches: [], lowestAllowed: null, perTarget: {} };
    if (rootConstraintRaw !== null) {
      root.constraint = clean(rootConstraintRaw, MAX_CONSTRAINT_LEN);
      root.parsed = parseConstraint(rootConstraintRaw);
      root.readable = root.parsed.ok;
      if (!root.parsed.ok) report.warnings.push('The root php constraint "' + root.constraint + '" could not be read: ' + root.parsed.error + '.');
      else for (const w of root.parsed.warnings) report.warnings.push('Root php constraint: ' + w + '.');
    } else if (json) {
      report.warnings.push('composer.json has no "php" requirement, so it says nothing about supported PHP versions.');
    }
    if (own(platform, 'php') && typeof platform.php === 'string') {
      root.platformPhp = clean(platform.php, 40);
      const pv = parseVersion(platform.php);
      root.platformPhpReadable = !!pv;
      if (!pv) report.warnings.push('config.platform.php "' + root.platformPhp + '" could not be read.');
    } else if (own(platform, 'php') && platform.php !== false) {
      report.warnings.push('config.platform.php is not a version string and was ignored.');
    }
    if (root.parsed && root.parsed.ok) {
      root.allowedBranches = allowedBranches(root.parsed);
      root.lowestAllowed = root.allowedBranches[0] || null;
    }
    if (root.platformPhp && root.platformPhpReadable && root.parsed && root.parsed.ok) {
      const pv = parseVersion(root.platformPhp);
      if (!root.parsed.intervals.some((iv) => inInterval(iv, pv))) report.warnings.push('config.platform.php ' + root.platformPhp + ' is outside the root php constraint ' + root.constraint + '.');
    }

    // ---- extensions (collected from root, platform config and every package)
    const exts = new Map(); // name -> {by:Set, total}
    const addExt = (name, by) => {
      const n = clean(name, 60).toLowerCase();
      let e = exts.get(n);
      if (!e) { e = { by: new Set(), total: 0 }; exts.set(n, e); }
      e.total++;
      if (e.by.size < 8) e.by.add(clean(by));
    };
    for (const k of Object.keys(rootRequire)) if (/^ext-/i.test(k)) addExt(k, 'root require');
    for (const k of Object.keys(rootRequireDev)) if (/^ext-/i.test(k)) addExt(k, 'root require-dev');
    for (const k of Object.keys(platform)) if (/^ext-/i.test(k)) addExt(k, 'config.platform');

    // ---- lock packages
    const packages = [];
    const lockVersions = new Map(), lockPhp = new Map();
    const names = new Set([...Object.keys(rootRequire), ...Object.keys(rootRequireDev)].map((n) => n.toLowerCase()));
    let skipped = 0;
    if (lock) {
      const add = (list, dev) => {
        for (const p of list) {
          if (!isObj(p) || typeof p.name !== 'string' || p.name === '') { skipped++; continue; }
          const name = p.name.toLowerCase();
          const req = isObj(p.require) ? p.require : {};
          const phpRaw = own(req, 'php') ? req.php : null;
          const entry = {
            name: clean(p.name), version: typeof p.version === 'string' ? clean(p.version, 60) : null, dev,
            constraint: phpRaw === null ? null : clean(phpRaw, MAX_CONSTRAINT_LEN),
            parsed: phpRaw === null ? null : parseConstraint(phpRaw),
            abandoned: p.abandoned === true ? true : typeof p.abandoned === 'string' && p.abandoned ? clean(p.abandoned) : false,
          };
          packages.push(entry);
          names.add(name);
          if (!lockVersions.has(name)) lockVersions.set(name, entry.version);
          if (!lockPhp.has(name)) lockPhp.set(name, entry.constraint);
          for (const k of Object.keys(req)) if (/^ext-/i.test(k)) addExt(k, p.name);
        }
      };
      add(lock.packages, false);
      if (Array.isArray(lock['packages-dev'])) add(lock['packages-dev'], true);
      if (skipped) report.warnings.push(skipped + ' entr' + (skipped === 1 ? 'y' : 'ies') + ' in composer.lock had no usable package name and were skipped.');
      if (isObj(lock.platform) && !json) {
        const lp = lock.platform;
        if (own(lp, 'php') && typeof lp.php === 'string') {
          root.constraint = clean(lp.php, MAX_CONSTRAINT_LEN);
          root.parsed = parseConstraint(lp.php);
          root.readable = root.parsed.ok;
          root.fromLockPlatform = true;
          if (root.parsed.ok) { root.allowedBranches = allowedBranches(root.parsed); root.lowestAllowed = root.allowedBranches[0] || null; }
          report.warnings.push('Root php constraint taken from the lock file "platform" section.');
        }
        for (const k of Object.keys(lp)) if (/^ext-/i.test(k)) addExt(k, 'lock platform');
      }
    }

    // ---- per-target analysis
    const targets = [];
    for (const br of TARGETS) {
      const t = { branch: br, status: branchStatus(br, today), root: 'none', blockers: [], devBlockers: [], counts: { declared: 0, open: 0, blocked: 0, noConstraint: 0, unreadable: 0 }, overall: null };
      if (root.parsed && root.parsed.ok) t.root = classifyMinor(root.parsed, br);
      else if (root.parsed) t.root = 'unreadable';
      for (const p of packages) {
        if (!p.parsed) { t.counts.noConstraint++; continue; }
        if (!p.parsed.ok) { t.counts.unreadable++; continue; }
        const c = classifyMinor(p.parsed, br);
        if (c === 'blocked') {
          t.counts.blocked++;
          const item = { name: p.name, version: p.version, constraint: p.constraint, dev: p.dev };
          (p.dev ? t.devBlockers : t.blockers).push(item);
        } else t.counts[c]++;
      }
      if (t.blockers.length) t.overall = 'blocked';
      else if (t.devBlockers.length) t.overall = 'blocked-dev-only';
      else if (t.root === 'blocked') t.overall = 'root-only';
      else if (t.root === 'declared') t.overall = 'declared';
      else t.overall = 'open';
      t.blockersTotal = t.blockers.length; t.devBlockersTotal = t.devBlockers.length;
      t.blockers = t.blockers.slice(0, MAX_LIST); t.devBlockers = t.devBlockers.slice(0, MAX_LIST);
      targets.push(t);
    }

    // ---- window the whole dependency set allows (root + every package)
    const jointAllowed = BRANCHES.filter((b) => {
      if (root.parsed && root.parsed.ok && classifyMinor(root.parsed, b.v) === 'blocked') return false;
      return !packages.some((p) => p.parsed && p.parsed.ok && classifyMinor(p.parsed, b.v) === 'blocked');
    }).map((b) => b.v);
    const lockFloor = packages.some((p) => p.parsed && p.parsed.ok) ? jointAllowed[0] || null : null;

    // ---- verdict
    const anyConstraint = !!(root.parsed && root.parsed.ok) || packages.some((p) => p.parsed && p.parsed.ok);
    const verdict = makeVerdict(root, anyConstraint ? jointAllowed : [], today, !!json, !!lock);

    // ---- abandoned
    const abandoned = packages.filter((p) => p.abandoned).map((p) => ({ name: p.name, version: p.version, dev: p.dev, replacement: p.abandoned === true ? null : p.abandoned }));

    // ---- frameworks
    const rootType = json && typeof json.type === 'string' ? json.type : '';
    const frameworks = detectFrameworks(rootType, names, lockVersions, lockPhp);
    const rootName = json && typeof json.name === 'string' ? clean(json.name) : null;

    // ---- extensions report
    const extensions = [...exts.entries()].sort((a, b) => a[0] < b[0] ? -1 : 1).slice(0, MAX_LIST).map(([name, e]) => {
      const note = own(EXT_NOTES, name) ? EXT_NOTES[name] : null;
      return { name, requiredBy: [...e.by], count: e.total, note: note ? note.note : null, affectsFrom: note ? note.since : null };
    });

    // ---- scope flags (things that make an upgrade bigger, as far as these files show)
    const flags = [];
    if (!hasLock) flags.push('No composer.lock: without it the exact package versions are unknown.');
    if (abandoned.length) flags.push(abandoned.length + ' abandoned package' + (abandoned.length === 1 ? '' : 's') + ' in the lock file; each needs a replace, fork or drop decision.');
    if (root.parsed && root.parsed.ok && root.allowedBranches.length && compareBranch(root.allowedBranches[root.allowedBranches.length - 1], '5.6') < 0) flags.push('Root constraint only allows PHP below 5.6.');
    if (root.platformPhp && root.platformPhpReadable) { const pv = parseVersion(root.platformPhp); if (pv[0] < 5 || (pv[0] === 5 && pv[1] < 6)) flags.push('config.platform.php is below 5.6.'); }
    const ext84 = extensions.filter((e) => e.affectsFrom === '8.4');
    if (ext84.length) flags.push('Requires extension' + (ext84.length === 1 ? '' : 's') + ' no longer shipped with PHP 8.4: ' + ext84.map((e) => e.name).join(', ') + '.');
    const tg = targets.find((t) => t.branch === '8.3');
    if (tg && tg.blockersTotal) flags.push(tg.blockersTotal + ' locked package' + (tg.blockersTotal === 1 ? '' : 's') + ' exclude PHP 8.3 in their own php constraint.');

    Object.assign(report, {
      ok: true,
      input: { composerJson: !!json, composerLock: !!lock, packages: packages.filter((p) => !p.dev).length, devPackages: packages.filter((p) => p.dev).length },
      project: { name: rootName, type: rootType ? clean(rootType, 60) : null },
      root: { constraint: root.constraint, readable: root.readable, platformPhp: root.platformPhp, allowedBranches: root.allowedBranches, lowestAllowed: root.lowestAllowed, fromLockPlatform: !!root.fromLockPlatform },
      dependencyWindow: { allowedByEverything: jointAllowed, lowest: lockFloor },
      verdict, targets, abandoned: abandoned.slice(0, MAX_LIST), abandonedTotal: abandoned.length, frameworks,
      extensions, flags,
      packagesWithoutPhpConstraint: packages.filter((p) => !p.parsed).length,
    });
    report.warnings = report.warnings.slice(0, 50);
    return report;
  }

  function compareBranch(a, b) {
    const [a1, a2] = a.split('.').map(Number), [b1, b2] = b.split('.').map(Number);
    return a1 !== b1 ? a1 - b1 : a2 - b2;
  }

  function makeVerdict(root, jointAllowed, today, hasJson, hasLock) {
    const v = { level: 'unknown', basis: 'none', branch: null, text: '', status: null, soon82: false };
    const status82 = branchStatus('8.2', today);
    // Best evidence first: a platform pin, then the oldest PHP the whole file set allows.
    if (root.platformPhp && root.platformPhpReadable) {
      const pv = parseVersion(root.platformPhp);
      const br = pv[0] + '.' + pv[1];
      const st = branchStatus(br, today);
      v.basis = 'platform'; v.branch = br; v.status = st;
      if (st) return finish(v, st, 'config.platform.php pins Composer to PHP ' + root.platformPhp + ' (branch ' + br + ')', true);
      v.text = 'config.platform.php is ' + root.platformPhp + ', a branch this scan has no support dates for.';
      return v;
    }
    const lowest = (hasLock && jointAllowed.length ? jointAllowed[0] : null) || root.lowestAllowed;
    if (!lowest) {
      if (root.parsed && !root.parsed.ok) v.text = 'The root php constraint is unreadable, so no PHP support status can be given.';
      else if (root.parsed && root.parsed.ok) v.text = 'No known PHP branch satisfies the declared constraints. Check composer.json by hand.';
      else v.text = 'No php constraint was found, so these files do not say which PHP versions are supported.';
      return v;
    }
    const st = branchStatus(lowest, today);
    v.basis = 'constraint'; v.branch = lowest; v.status = st;
    const what = hasLock && jointAllowed.length && lowest === jointAllowed[0] && lowest !== root.lowestAllowed
      ? 'the dependencies together need at least PHP ' + lowest
      : 'the declared constraint (' + (root.constraint || '?') + ') allows PHP ' + lowest + ' and newer';
    return finish(v, st, what, false);

    function finish(vv, s, basisText, pinned) {
      vv.level = s.state === 'eol' ? 'eol' : s.endingSoon ? 'ending-soon' : 'supported';
      const when = s.state === 'eol'
        ? 'PHP ' + s.branch + ' reached end of life on ' + s.securityEnds + ' (php.net).'
        : 'PHP ' + s.branch + ' gets security fixes until ' + s.securityEnds + ' (' + s.daysToSecurityEnd + ' day' + (s.daysToSecurityEnd === 1 ? '' : 's') + ' from ' + today + ').';
      vv.text = (pinned ? '' : 'Oldest PHP these files permit: ' + s.branch + '. ') + (pinned ? basisText : basisText.charAt(0).toUpperCase() + basisText.slice(1)) + '. ' + when +
        (pinned ? '' : ' This is the oldest version allowed, not necessarily the one your server runs.');
      vv.soon82 = !!(status82 && status82.state !== 'eol' && status82.endingSoon);
      return vv;
    }
  }

  // ---------------------------------------------------------------- text report (CLI)
  function formatText(r) {
    const L = [];
    if (!r.ok) {
      L.push('PHP upgrade readiness scan: cannot continue');
      for (const e of r.errors) L.push('  error: ' + e);
      return L.join('\n') + '\n';
    }
    L.push('PHP upgrade readiness scan  (support dates from php.net, checked ' + r.dataAsOf + '; today ' + r.today + ')');
    if (r.project.name) L.push('Project: ' + r.project.name);
    L.push('Files: composer.json ' + (r.input.composerJson ? 'yes' : 'NO') + ', composer.lock ' + (r.input.composerLock ? 'yes' : 'NO') +
      (r.input.composerLock ? ' (' + r.input.packages + ' packages, ' + r.input.devPackages + ' dev)' : ''));
    L.push('');
    L.push('VERDICT [' + r.verdict.level.toUpperCase() + ']');
    L.push('  ' + r.verdict.text);
    L.push('');
    L.push('Root php constraint: ' + (r.root.constraint || '(none)') + (r.root.platformPhp ? '   config.platform.php: ' + r.root.platformPhp : ''));
    if (r.dependencyWindow.lowest) L.push('Lowest PHP all dependencies allow together: ' + r.dependencyWindow.lowest);
    L.push('');
    L.push('Upgrade targets');
    const word = { blocked: 'BLOCKED by dependencies', 'blocked-dev-only': 'blocked by dev dependencies only', 'root-only': 'only composer.json must be widened', open: 'allowed, not proven (open-ended range)', declared: 'declared by the constraints, not tested' };
    for (const t of r.targets) {
      const s = t.status;
      L.push('  PHP ' + t.branch + ' (' + label[s.state] + ' until ' + s.securityEnds + '): ' + word[t.overall]);
      if (t.root === 'open') L.push('      root constraint is open-ended: allowed, not proven');
      L.push('      packages: ' + t.counts.declared + ' declared, ' + t.counts.open + ' open-ended, ' + t.counts.blocked + ' blocked, ' + t.counts.noConstraint + ' with no php constraint' + (t.counts.unreadable ? ', ' + t.counts.unreadable + ' unreadable' : ''));
      for (const b of t.blockers.slice(0, 15)) L.push('      - ' + b.name + ' ' + (b.version || '') + ' requires php ' + b.constraint);
      if (t.blockersTotal > 15) L.push('      ... and ' + (t.blockersTotal - 15) + ' more');
      for (const b of t.devBlockers.slice(0, 5)) L.push('      - (dev) ' + b.name + ' ' + (b.version || '') + ' requires php ' + b.constraint);
    }
    L.push('');
    L.push('Framework: ' + (r.frameworks.length ? r.frameworks.map((f) => f.name + (f.version ? ' ' + f.version : '') + (f.requiresPhp ? ' (its own php: ' + f.requiresPhp + ')' : '') + ' via ' + f.via).join('; ') : 'none detected'));
    L.push('Abandoned packages: ' + (r.abandonedTotal ? r.abandonedTotal : 'none'));
    for (const a of r.abandoned.slice(0, 20)) L.push('  - ' + a.name + ' ' + (a.version || '') + (a.replacement ? ' (suggested replacement: ' + a.replacement + ')' : '') + (a.dev ? ' [dev]' : ''));
    if (r.extensions.length) {
      L.push('Extensions required: ' + r.extensions.map((e) => e.name).join(', '));
      for (const e of r.extensions.filter((x) => x.note)) L.push('  ! ' + e.name + ': ' + e.note + ' (required by ' + e.requiredBy.join(', ') + ')');
    }
    if (r.flags.length) { L.push(''); L.push('Flags'); for (const f of r.flags) L.push('  - ' + f); }
    if (r.warnings.length) { L.push(''); L.push('Warnings'); for (const w of r.warnings) L.push('  - ' + w); }
    L.push('');
    L.push('What this scan cannot see');
    for (const l of r.limits) L.push('  - ' + l);
    return L.join('\n') + '\n';
  }

  return {
    scan, formatText, parseConstraint, satisfies, classifyMinor, allowedBranches, branchStatus, clean,
    BRANCHES, TARGETS, DATA_AS_OF, DATA_SOURCES, LIMITS, MAX_INPUT_BYTES,
  };
});
