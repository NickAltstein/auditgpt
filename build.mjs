import { build } from 'esbuild';
import { chmodSync } from 'node:fs';

await build({
  entryPoints: ['src/cli.ts'],
  bundle: true,
  platform: 'node',
  target: 'node18',
  outfile: 'bin/auditgpt.js',
});

chmodSync('bin/auditgpt.js', 0o755);
console.log('Build complete: bin/auditgpt.js');

// Agent Reliability Lab standalone CLI. `pg` is kept external: it is a
// devDependency resolved from node_modules at runtime, so the published
// zero-dependency artifact is unaffected (ADR-005).
await build({
  entryPoints: ['src/lab/main.ts'],
  bundle: true,
  platform: 'node',
  target: 'node18',
  format: 'cjs',
  outfile: 'build/lab.js',
  external: ['pg'],
  banner: {
    js: '// Agent Reliability Lab — built from src/lab/. Do not edit. See REPRODUCIBILITY.md.',
  },
});

console.log('Build complete: build/lab.js');

// Library bundle for tests and programmatic use (does not execute the CLI).
await build({
  entryPoints: ['src/lab/index.ts'],
  bundle: true,
  platform: 'node',
  target: 'node18',
  format: 'cjs',
  outfile: 'build/lab.lib.js',
  external: ['pg'],
});
console.log('Build complete: build/lab.lib.js');
