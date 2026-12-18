// Constraint corpus and version list shared by the Composer comparison.
import { readFileSync, readdirSync, existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

export const VERSIONS = ['0.1.0', '1.0.0', '5.6.0', '5.6.40', '7.0.0', '7.2.0', '7.2.4', '7.2.5', '7.4.0', '7.4.33', '8.0.0', '8.0.30', '8.1.0', '8.1.5', '8.1.34', '8.2.0', '8.2.99', '8.3.0', '8.3.5', '8.3.99', '8.4.0', '8.4.1', '8.5.0', '8.5.14', '8.6.0', '9.0.0', '10.0.0'];

const CURATED = [
  '*', '>=7.2', '>= 7.2', '>=7.2.5', '>7.2', '>7.2.5', '<8.0', '<=8.0', '<=8.0.5', '<8.0.5', '=7.4', '==7.4.33', '7.4', '7.4.33', '!=8.1', '!=8.1.5', '<>7.4',
  '^7.4', '^7.4.0', '^7.4.5', '^8', '^8.0', '^8.1', '^8.1.2', '^0', '^0.0', '^0.3', '^0.3.5', '^0.0.3', '^1', '^1.0',
  '~7.4', '~7.4.0', '~7.4.5', '~8', '~8.1', '~8.1.0', '~8.1.2', '~1', '~1.2.3.4',
  '8.*', '8.1.*', '8.x', '8.1.x', '7.*.*', '7.4.*',
  '>=7.2 <8.0', '>=7.2,<8.0', '>=7.2, <8.0', '>=7.2 , <8.0', '>=5.3 <7.0', '>7.4 <8.2', '>=8.1 <8.3.5', '>=8.0 !=8.1.0',
  '^7.4 || ^8.0', '^7.4|^8.0', '^7.4 | ^8.0', '~7.4.0 || ~8.0.0', '>=7.2 <8 || >=8.1', '7.4.* || 8.0.*', '^5.6 || ^7.0 || ^8.0',
  '7.2 - 8.1', '7.2.0 - 8.1.5', '7.2 - 8', '7.2 - 8.1.5', '7 - 8', '5.3.0 - 5.6.99', '7.2.5 - 8.0',
  '>=5.3.0', '>=5.4', '>=7.0.0', '>=8.0', '>=8.1', '>=8.2', '>=8.3', '>=8.4.1', '>=8.5',
  '^8.2 || ^8.3', '~8.2.0 || ~8.3.0 || ~8.4.0', '^8.3', '^8.4', '^8.5', '^8.6',
  '>=5.3.3,<8.4', '<7', '<7.0.0', '<9', '<=8', '>5', '^7', '^7.0', '~7', 'v8.1.0', '8.1.0.0', '8.1.0.5',
  '^8.1@dev', '>=8.0-dev', '>=8.0.0-RC1', '8.1.0-beta1', '>=7.1.3|>=7.2', '>=7.0 <7.5 || >=8.0 <8.2',
  // things Composer rejects (expected: unreadable)
  '', 'foo', 'dev-master', '>=', '^', '~', '1.2.3.4.5', '>=7.2 ||', '|| >=7.2', '8.1 as 7.4', '>=8.1.*.2', '7.2 -', 'x.y',
];

export function corpus() {
  const set = new Set(CURATED);
  const dir = join(dirname(fileURLToPath(import.meta.url)), 'fixtures', 'real');
  if (existsSync(dir)) {
    for (const d of readdirSync(dir, { withFileTypes: true })) {
      if (!d.isDirectory()) continue;
      try {
        const lock = JSON.parse(readFileSync(join(dir, d.name, 'composer.lock'), 'utf8'));
        for (const p of [...lock.packages, ...(lock['packages-dev'] || [])]) if (p.require && typeof p.require.php === 'string') set.add(p.require.php);
        const j = JSON.parse(readFileSync(join(dir, d.name, 'composer.json'), 'utf8'));
        if (j.require && typeof j.require.php === 'string') set.add(j.require.php);
      } catch { /* fixture missing */ }
    }
  }
  return [...set];
}
