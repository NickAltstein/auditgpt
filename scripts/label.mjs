#!/usr/bin/env node
// scripts/label.mjs — label/comment-style assertion by file type.
//
// Discipline rule: before writing a label (hash stamp, provenance tag) into a
// file, ASSERT the file type and emit the label in that file type's comment
// style:
//   .mjs / .js  ->  // <text>
//   .sh         ->  # <text>
//   .html / .htm -> <!-- <text> -->
// Anything else is refused rather than guessed.
//
// --selfcheck exercises the assertion paths; verify/discipline.mjs runs it.

export function labelStyleFor(filePath) {
  const ext = filePath.toLowerCase().split('.').pop();
  if (ext === 'mjs' || ext === 'js') return { style: 'line', prefix: '// ' };
  if (ext === 'sh') return { style: 'line', prefix: '# ' };
  if (ext === 'html' || ext === 'htm') return { style: 'block', open: '<!-- ', close: ' -->' };
  throw new Error(`LABEL RULE: refusing to write a label into '${filePath}' — no comment style defined for extension .${ext}; extend scripts/label.mjs explicitly instead of guessing`);
}

export function labelFor(filePath, text) {
  const s = labelStyleFor(filePath);
  if (s.style === 'line') return `${s.prefix}${text}`;
  return `${s.open}${text}${s.close}`;
}

if (process.argv[2] === '--selfcheck') {
  const checks = [
    ['a.mjs', labelFor('a.mjs', 'x') === '// x'],
    ['b.js', labelFor('b.js', 'x') === '// x'],
    ['c.sh', labelFor('c.sh', 'x') === '# x'],
    ['d.html', labelFor('d.html', 'x') === '<!-- x -->'],
  ];
  let refused = false;
  try { labelFor('e.json', 'x'); } catch { refused = true; }
  const ok = checks.every(([, v]) => v) && refused;
  console.log(ok
    ? 'LABEL SELF-CHECK OK: // .mjs, # .sh, <!-- --> .html, others refused'
    : 'LABEL SELF-CHECK FAILED');
  process.exit(ok ? 0 : 1);
}
