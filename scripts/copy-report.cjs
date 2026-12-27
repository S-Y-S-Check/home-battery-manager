/**
 * Writes the copies of settings/report.js, wide.js, shell.js, sheet.js,
 * tower.js, today.js, find.js, change.js and backup.js inside the script of
 * settings/index.html, 6 spaces in, each between its two comment lines; zone.js
 * goes into every widget too and tower.js into "Thuisaccu nu". Run it after a
 * change of one of them (Prettier first):
 *
 *   npx prettier --write settings/*.js && node scripts/copy-report.cjs
 *
 * test/settings/report-copy, wide-copy, shell-copy, sheet-copy, tower-copy,
 * today-copy, find-copy, change-copy and backup-copy (.test.ts) fail while an
 * original and its copy differ.
 */
const fs = require('node:fs');
const path = require('node:path');

const root = path.join(__dirname, '..');
const page = path.join(root, 'settings/index.html');
const html = fs.readFileSync(page, 'utf8').split('\n');

const FILES = [
  'report.js',
  'wide.js',
  'shell.js',
  'sheet.js',
  'tower.js',
  'today.js',
  'find.js',
  'change.js',
  'backup.js',
];
for (const file of FILES) {
  const from = html.indexOf(`      // ${file}: start of the copy`);
  const to = html.indexOf(`      // ${file}: end of the copy`);
  if (from < 0 || to < from) throw new Error(`no place for ${file}`);
  const copy = fs
    .readFileSync(path.join(root, 'settings', file), 'utf8')
    .replace(/\n$/, '')
    .split('\n')
    .map(line => (line === '' ? '' : `      ${line}`));
  html.splice(from + 1, to - from - 1, ...copy);
  console.log(`${file} copied: ${copy.length} lines`);
}
fs.writeFileSync(page, html.join('\n'));

// zone.js, the clock of the Homey: into the page and into every widget
// (test/settings/zone-copy.test.ts).
const zone = fs
  .readFileSync(path.join(root, 'settings/zone.js'), 'utf8')
  .replace(/^(?=.)/gm, '      ');
const widgets = fs
  .readdirSync(path.join(root, 'widgets'))
  .map(id => path.join(root, 'widgets', id, 'public/index.html'));
for (const file of [page, ...widgets]) {
  const text = fs.readFileSync(file, 'utf8');
  const start = '      // zone.js: start of the copy\n';
  const from = text.indexOf(start);
  const to = text.indexOf('      // zone.js: end of the copy\n');
  if (from < 0 || to < from) throw new Error(`no place for it: ${file}`);
  fs.writeFileSync(
    file,
    text.slice(0, from + start.length) + zone + text.slice(to)
  );
}
console.log(`zone.js copied: the page and ${widgets.length} widgets`);

// tower.js, the battery upright: also into the widget "Thuisaccu nu".
{
  const file = path.join(root, 'widgets/battery/public/index.html');
  const text = fs.readFileSync(file, 'utf8');
  const copy = fs
    .readFileSync(path.join(root, 'settings/tower.js'), 'utf8')
    .replace(/^(?=.)/gm, '      ');
  const start = '      // tower.js: start of the copy\n';
  const from = text.indexOf(start);
  const to = text.indexOf('      // tower.js: end of the copy\n');
  if (from < 0 || to < from) throw new Error('no place for tower.js');
  fs.writeFileSync(
    file,
    text.slice(0, from + start.length) + copy + text.slice(to)
  );
  console.log('tower.js copied: the widget');
}
