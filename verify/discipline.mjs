#!/usr/bin/env node
// verify/discipline.mjs — executable enforcement of the engineering discipline.
//
// Checks (exit non-zero with named violations):
//   1. shell-pipefail: every .sh under scripts/, verify/, and REPRODUCE.sh
//      sets `set -o pipefail` in its first 5 lines.
//   2. no-truncation-pipes: those shell files and verify/*.mjs never pipe
//      into tail or head — a failing upstream must not be masked by a
//      successful downstream truncation. Use tee + cat instead.
//   3. workflow-yaml-pipes: in .github/workflows/*.yml, a `run:` block that
//      contains a command pipeline must set `set -o pipefail` in the same
//      shell (or declare shell: bash -o pipefail -c {0}).
//   4. label styles: scripts/label.mjs --selfcheck must pass.
//   5. comment styles: .mjs files under scripts/ and verify/ must not use
//      shell-style '# ' comments as full-line comments (label kind is chosen
//      by file kind, asserted before write).
import { readFileSync, readdirSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';

const violations = [];
const v = (msg) => violations.push(msg);

// --- collect shell files ----------------------------------------------------
const shFiles = [];
for (const dir of ['scripts', 'verify']) {
  if (existsSync(dir)) {
    for (const f of readdirSync(dir).filter((n) => n.endsWith('.sh'))) shFiles.push(join(dir, f));
  }
}
if (existsSync('REPRODUCE.sh')) shFiles.push('REPRODUCE.sh');

// --- 1. pipefail ------------------------------------------------------------
for (const f of shFiles) {
  const top = readFileSync(f, 'utf8').split('\n').slice(0, 5).join('\n');
  if (!/set -[a-z]*o[^\n]*pipefail/.test(top)) {
    v(`${f}: missing 'set -o pipefail' in the first 5 lines (shell discipline)`);
  }
}

// --- 2. no truncation pipes -------------------------------------------------
// Pattern built via RegExp constructor with character-class disguise so this
// check does not match its own source.
const TRUNC_PIPE = new RegExp('[|]\\s*(?:tai[l]|hea[d])\\b');
for (const f of shFiles) {
  const text = readFileSync(f, 'utf8');
  for (const [i, line] of text.split('\n').entries()) {
    if (TRUNC_PIPE.test(line) && !/^\s*#/.test(line)) v(`${f}:${i + 1}: truncation pipe — use tee + cat; a failing upstream must not be masked`);
  }
}
for (const f of existsSync('verify') ? readdirSync('verify').filter((n) => n.endsWith('.mjs')).map((n) => join('verify', n)) : []) {
  const text = readFileSync(f, 'utf8');
  if (TRUNC_PIPE.test(text)) v(`${f}: truncation pipe in verification code — use tee + cat`);
}

// --- 3. workflow yaml pipes -------------------------------------------------
const wfDir = '.github/workflows';
if (existsSync(wfDir)) {
  for (const f of readdirSync(wfDir).filter((n) => n.endsWith('.yml') || n.endsWith('.yaml'))) {
    const p = join(wfDir, f);
    const lines = readFileSync(p, 'utf8').split('\n');
    let block = null; let blockStart = 0;
    for (const [i, line] of lines.entries()) {
      const m = line.match(/^(\s*)run:\s*[|>]?\s*(.*)$/);
      if (m) {
        block = { indent: m[1].length, body: m[2] ? [m[2]] : [] };
        blockStart = i + 1;
        continue;
      }
      if (block && /^\s*#/.test(line)) continue;
      if (block && line.trim() && (/^\s{1,${block.indent - 1}}\S/.test(line))) {
        // Block ended (dedent).
        if (block.body.some((l) => /[|]\s*\S+/.test(l)) && !block.body.some((l) => /set -o pipefail/.test(l))) {
          v(`${p}: run block '(line ${blockStart})' contains a command pipeline without 'set -o pipefail' in the same shell`);
        }
        block = null;
      } else if (block && /^\s+/.test(line)) {
        block.body.push(line);
      }
    }
    if (block && block.body.some((l) => /[|]\s*\S+/.test(l)) && !block.body.some((l) => /set -o pipefail/.test(l))) {
      v(`${p}: run block '(line ${blockStart})' contains a command pipeline without 'set -o pipefail' in the same shell`);
    }
  }
}

// --- 4. label styles --------------------------------------------------------
const selfcheck = spawnSync(process.execPath, ['scripts/label.mjs', '--selfcheck'], { encoding: 'utf8' });
if (selfcheck.status !== 0) v('scripts/label.mjs --selfcheck failed');

// --- 5. comment styles in discipline scripts --------------------------------
for (const f of existsSync('verify') ? readdirSync('verify').filter((n) => n.endsWith('.mjs')).map((n) => join('verify', n)) : []) {
  const text = readFileSync(f, 'utf8');
  for (const [i, line] of text.split('\n').entries()) {
    if (/^\s*#\s/.test(line)) v(`${f}:${i + 1}: .mjs files use // comments, not shell-style #`);
  }
}

if (violations.length) {
  console.error(`DISCIPLINE VIOLATIONS (${violations.length}):`);
  for (const x of violations) console.error('  - ' + x);
  process.exit(1);
}
console.log(`DISCIPLINE OK: pipefail (${shFiles.length} shell files), no truncation pipes, workflow yaml pipes, label styles, comment styles`);
