// Regenerates tests/fixtures/composer-expected.json from the installed Composer (never installs anything).
import { execFileSync } from 'node:child_process';
import { mkdtempSync, symlinkSync, writeFileSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { corpus, VERSIONS } from '../tests/corpus.mjs';

const here = dirname(fileURLToPath(import.meta.url));
let composer;
try { composer = execFileSync('sh', ['-c', 'command -v composer'], { encoding: 'utf8' }).trim(); } catch { console.error('composer not found; nothing regenerated'); process.exit(1); }
const tmp = mkdtempSync(join(tmpdir(), 'cmp-'));
const phar = join(tmp, 'composer.phar');
symlinkSync(realpathSync(composer), phar);
const input = JSON.stringify({ constraints: corpus(), versions: VERSIONS });
const out = execFileSync('php', [join(here, 'composer-semver.php'), phar], { input, encoding: 'utf8', maxBuffer: 1 << 26 });
const v = execFileSync(composer, ['--version', '--no-ansi'], { encoding: 'utf8' }).split('\n')[0];
writeFileSync(join(here, '..', 'tests', 'fixtures', 'composer-expected.json'), JSON.stringify({ generatedBy: v, versions: VERSIONS, results: JSON.parse(out) }, null, 1) + '\n');
console.log('wrote tests/fixtures/composer-expected.json (' + v + ')');
