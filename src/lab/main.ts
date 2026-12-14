// src/lab/main.ts — standalone lab CLI entry point.
// Built by `npm run build` to build/lab.js (pg kept external, resolved from
// the repository's node_modules at runtime). Invoked directly by tests and
// CI, and delegated to by `bin/auditgpt.js lab …` in a repository checkout.
import { Command } from 'commander';
import { registerLabCommand } from './cli';

const program = new Command();
program
  .name('auditgpt lab')
  .description('Agent Reliability Lab — continuous evaluation of agent configuration changes');

registerLabCommand(program, async () => true);

// Only parse when executed directly (the CJS bundle sets require.main).
/* eslint-disable @typescript-eslint/no-var-requires */
const isMain =
  typeof require !== 'undefined' && require.main === module;
if (isMain) {
  program.parseAsync().catch((err: any) => {
    console.error(err.message);
    process.exit(3);
  });
}
