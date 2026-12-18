#!/usr/bin/env node
// Inlines src/core.cjs into web/scan.template.html -> docs/index.html (one static file, no external requests).
// Use --check to fail when the committed page is out of date.
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join, dirname } from 'node:path';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const core = readFileSync(join(root, 'src/core.cjs'), 'utf8').replace(/<\/script/gi, '<\\/script');
const tpl = readFileSync(join(root, 'web/scan.template.html'), 'utf8');
if (!tpl.includes('/*__CORE__*/')) throw new Error('template marker missing');
const html = tpl.replace('/*__CORE__*/', () => core);
const target = join(root, 'docs/index.html');
if (process.argv.includes('--check')) {
  if (!existsSync(target) || readFileSync(target, 'utf8') !== html) { console.error('docs/index.html is out of date: run make build'); process.exit(1); }
  console.log('docs/index.html is up to date');
} else { writeFileSync(target, html); console.log('wrote docs/index.html (' + html.length + ' bytes)'); }
