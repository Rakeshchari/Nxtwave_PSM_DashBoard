// One-time port of the tested, Google-independent engine from the Apps Script project into this app.
// Usage: node scripts/port-core.mjs <path-to-PSM-Dashboard/src>
// Output: src/core/engine.generated.js (then owned and maintained here).
import fs from 'node:fs';
import path from 'node:path';

const src = process.argv[2];
if (!src) throw new Error('Pass the Apps Script src folder');
const read = (f) => fs.readFileSync(path.join(src, f), 'utf8');

/** Extracts one top-level function (by name) from a file. */
function fn(file, name) {
  const text = read(file);
  const start = text.search(new RegExp('^(/\\*\\*[\\s\\S]*?\\*/\\n)?function ' + name + '\\(', 'm'));
  if (start === -1) throw new Error(name + ' not found in ' + file);
  const open = text.indexOf('{', text.indexOf('function ' + name + '(', start));
  let depth = 0, i = open;
  for (; i < text.length; i++) {
    if (text[i] === '{') depth++;
    else if (text[i] === '}') { depth--; if (depth === 0) break; }
  }
  return text.slice(start, i + 1);
}

const whole = ['Config.js', 'Utils.js', 'Ownership.js', 'Normalizer.js', 'Comparator.js', 'Rules.js', 'Engine.js', 'DashboardData.js']
  .map((f) => `// ---------------------------------------------------------------- from ${f}\n` + read(f));
const pieces = [
  `// ---------------------------------------------------------------- from Access.js / Admin.js (pure parts)`,
  fn('Access.js', 'findUser'),
  fn('Access.js', 'isAdmin_'),
  fn('Admin.js', 'planMainSheetImport')
];

let out = whole.concat(pieces).join('\n\n');
out = out.replace(/^var CONFIG = /m, 'export const CONFIG = ');
out = out.replace(/^function (\w+)\(/gm, 'export function $1(');
// Controllable clock (tests / demo): nowDate_() reads clock.now().
out = out.replace(/export function nowDate_\(\) \{\n  return new Date\(\);\n\}/, 'export const clock = { now: () => new Date() };\nexport function nowDate_() {\n  return clock.now();\n}');

const header = `/* eslint-disable */
// @ts-nocheck
/**
 * PSM Tracker core engine — pure logic, no I/O.
 * Ported verbatim from the Apps Script project (where it is covered by 200+ tests) by scripts/port-core.mjs,
 * then maintained here. Typed entry points are in src/core/index.ts.
 */
`;
fs.mkdirSync('src/core', { recursive: true });
fs.writeFileSync('src/core/engine.generated.js', header + out + '\n');
console.log('wrote src/core/engine.generated.js', out.split('\n').length, 'lines');
