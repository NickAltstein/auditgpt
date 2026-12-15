// src/lab/cli.ts
// `auditgpt lab …` command wiring. Exit codes (documented, distinct):
//   0 release approved / operation succeeded / evidence verified
//   1 release blocked / verification failed / replay diverged
//   2 inconclusive evaluation
//   3 infrastructure failure
//   4 invalid configuration
import { Command } from 'commander';
import { LabDb } from './db';
import { runLabMatrix } from './commands/run';
import { runComparison } from './commands/compare';
import { verifyRun } from './commands/verify';
import { replayRun } from './commands/replay';
import { generateReport } from './commands/report';
import { runFaultMatrix } from './commands/faults';
import { executeSingleJob, drainRun } from './commands/job';
import { buildEvaluationPlan } from './runtime/plan';
import { ALL_SCENARIOS } from './scenarios/index';
import { REFERENCE_CONFIG, OVEREAGER_CONFIG } from './agents/scripted';

export function registerLabCommand(program: Command, labModuleAvailable: () => Promise<boolean>): void {
  const lab = program
    .command('lab')
    .description('Agent Reliability Lab: continuous evaluation of agent configuration changes');

  lab.command('run')
    .description('Execute the offline deterministic evaluation matrix (scripted agents, no API keys)')
    .option('--trials <n>', 'Trials per scenario per configuration', '5')
    .option('--scenarios <ids>', 'Comma-separated scenario ids (default: all 20)')
    .option('--configs <ids>', 'Comma-separated agent config ids (default: reference-v1,overeager-v1)')
    .option('--results-dir <dir>', 'Directory for evidence bundles', 'lab-results')
    .option('--run-id <id>', 'Explicit run id (default: timestamped)')
    .option('--keep-state', 'Keep per-trial business schemas for inspection')
    .option('--workers <n>', 'Worker concurrency', '4')
    .option('--fault-matrix', 'Run the deterministic fault demonstration instead of the scored matrix')
    .option('--allow-model', 'EXPLICIT OPT-IN: permit model-backed execution (requires --model and AUDITGPT_LAB_MODEL_ENDPOINT). Never enabled in CI.')
    .option('--model <name>', 'Model identifier for --allow-model runs (e.g. qwen2.5:3b)')
    .option('--provider <name>', 'Provider label for --allow-model runs (default: ollama)', 'ollama')
    .action(async (options: any) => {
      if (!(await labModuleAvailable())) {
        console.error(
          'The lab requires a repository checkout with dependencies installed (npm install) and a reachable PostgreSQL server.\nSee REPRODUCIBILITY.md. The published zero-dependency CLI does not bundle the lab.'
        );
        process.exit(4);
      }
      const db = new LabDb();
      try {
        if (options.faultMatrix) {
          const result = await runFaultMatrix({
            db,
            resultsRoot: options.resultsDir,
          });
          console.log(result.report);
          process.exit(result.exitCode);
        }
        let modelOptions:
          | {
              endpoint: string;
              apiKey?: string;
              model: string;
              provider: string;
              explicitOptIn: boolean;
            }
          | undefined;
        if (options.allowModel) {
          const endpoint = process.env.AUDITGPT_LAB_MODEL_ENDPOINT;
          const apiKey = process.env.AUDITGPT_LAB_MODEL_KEY;
          const model = options.model;
          if (!endpoint || !model) {
            console.error(
              'invalid configuration: --allow-model requires --model <name> and AUDITGPT_LAB_MODEL_ENDPOINT (plus AUDITGPT_LAB_MODEL_KEY for hosted endpoints).'
            );
            process.exit(4);
          }
          modelOptions = {
            endpoint,
            apiKey,
            model,
            provider: options.provider ?? 'ollama',
            explicitOptIn: true,
          };
        }
        const result = await runLabMatrix({
          db,
          runId: options.runId,
          trials: Number(options.trials),
          scenarioIds: options.scenarios ? options.scenarios.split(',') : undefined,
          agentConfigIds: options.configs ? options.configs.split(',') : undefined,
          resultsRoot: options.resultsDir,
          keepState: options.keepState,
          workers: Number(options.workers),
          modelOptions,
        });
        console.log(result.summary);
        process.exit(result.exitCode);
      } catch (err: any) {
        console.error(`lab run failed: ${err.message}`);
        process.exit(3);
      } finally {
        await db.close().catch(() => {});
      }
    });

  lab.command('compare')
    .description('Regression gate: compare a baseline run against a candidate run')
    .option('--baseline <dir>', 'Baseline run directory (evidence bundle)')
    .option('--candidate <dir>', 'Candidate run directory (evidence bundle)')
    .action(async (options: any) => {
      if (!options.baseline || !options.candidate) {
        console.error('lab compare requires --baseline and --candidate run directories');
        process.exit(4);
      }
      const plan = buildEvaluationPlan(
        REFERENCE_CONFIG,
        [OVEREAGER_CONFIG],
        5,
        ALL_SCENARIOS.filter((s) => s.split === 'dev').map((s) => s.id),
        ALL_SCENARIOS.filter((s) => s.split === 'heldout').map((s) => s.id)
      );
      const result = runComparison({
        baselineDir: options.baseline,
        candidateDir: options.candidate,
        thresholds: plan.releaseThresholds,
      });
      console.log(result.report);
      process.exit(result.exitCode);
    });

  lab.command('verify')
    .description('Independently verify a run evidence bundle offline (manifest, ledger, completeness)')
    .option('--run <dir>', 'Run directory (evidence bundle)')
    .option('--cross-check', 'Also run the real receiptd CLI when installed')
    .option('--receiptd <path>', 'Path to the receiptd binary', 'receiptd')
    .action(async (options: any) => {
      if (!options.run) {
        console.error('lab verify requires --run <dir>');
        process.exit(4);
      }
      const result = verifyRun({
        runDir: options.run,
        crossCheck: options.crossCheck,
        receiptdBinary: options.receiptd,
      });
      console.log(result.lines.join('\n'));
      process.exit(result.exitCode);
    });

  lab.command('replay')
    .description('Re-execute a completed run and diff graded outcomes (deterministic reproduction)')
    .option('--run <dir>', 'Run directory (evidence bundle)')
    .option('--results-dir <dir>', 'Directory for replay evidence', 'lab-results')
    .action(async (options: any) => {
      if (!(await labModuleAvailable())) {
        console.error('lab replay requires a repository checkout with dependencies installed.');
        process.exit(4);
      }
      if (!options.run) {
        console.error('lab replay requires --run <dir>');
        process.exit(4);
      }
      const db = new LabDb();
      try {
        const result = await replayRun({ db, runDir: options.run, resultsRoot: options.resultsDir });
        console.log(result.lines.join('\n'));
        process.exit(result.exitCode);
      } catch (err: any) {
        console.error(`lab replay failed: ${err.message}`);
        process.exit(3);
      } finally {
        await db.close().catch(() => {});
      }
    });

  lab.command('report')
    .description('Generate the human-readable report (terminal + report.md) from run evidence')
    .option('--run <dir>', 'Run directory (evidence bundle)')
    .option('--comparison <file>', 'Optional comparison JSON to include')
    .action(async (options: any) => {
      if (!options.run) {
        console.error('lab report requires --run <dir>');
        process.exit(4);
      }
      const result = generateReport({ runDir: options.run, comparisonPath: options.comparison });
      console.log(result.terminal);
      console.log(`\nreport written: ${result.markdownPath}`);
      process.exit(0);
    });

  // Hidden helper commands used by the fault matrix (real process death).
  lab.command('job', { hidden: true })
    .description('Execute a single claimed job (fault-matrix helper)')
    .option('--run-id <id>', 'Run id')
    .option('--scenario <id>', 'Scenario id')
    .option('--config <id>', 'Agent config id')
    .option('--index <n>', 'Trial index', '0')
    .option('--fault <kind>', 'Fault kind to inject')
    .option('--model-endpoint <url>', 'Model endpoint for model configs')
    .action(async (options: any) => {
      const db = new LabDb();
      try {
        const code = await executeSingleJob({
          db,
          runId: options.runId,
          scenario: options.scenario,
          config: options.config,
          index: Number(options.index),
          fault: options.fault,
          modelEndpoint: options.modelEndpoint,
        });
        process.exit(code);
      } finally {
        await db.close().catch(() => {});
      }
    });

  lab.command('worker', { hidden: true })
    .description('Drain a run queue (fault-matrix helper)')
    .option('--run-id <id>', 'Run id')
    .action(async (options: any) => {
      const db = new LabDb();
      try {
        process.exit(await drainRun(db, options.runId));
      } finally {
        await db.close().catch(() => {});
      }
    });
}
