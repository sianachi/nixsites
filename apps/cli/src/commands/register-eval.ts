import type { Command } from 'commander';
import { petEval } from './pet-eval.ts';
import { petEvalChat } from './pet-eval-chat.ts';
import { petEvalStress } from './pet-eval-stress.ts';
import { petEvalWork } from './pet-eval-work.ts';
import { type Act } from './shared.ts';

/** Adds `eval` under the `pet` command, whose --workspace, --pet, --model and --api-url it reads. */
export function registerEvalCommands(program: Command, act: Act): void {
  const pet = program.commands.find((command) => command.name() === 'pet');
  if (pet === undefined) throw new Error('Register the pet command before its evaluations.');

  pet
    .command('eval')
    .description('Run a scripted companion evaluation against the connected provider.')
    .requiredOption('--suite <name>', 'evaluation suite: design, chat, workflows, stress, or work')
    .option('--live', 'workflows: run the listed cases using real provider credits', false)
    .option(
      '--checkpoint <file>',
      'chat/workflows: save results after each case and resume this run',
    )
    .option('--retry-failed', 'chat/workflows: re-run failed cases in the checkpoint', false)
    .option('--scenario <id>', 'design: run one scenario')
    .option('--case <id>', 'chat/workflows: select a case or a group by prefix such as context-*')
    .option('--runs <count>', 'chat/workflows: repeat each selected case this many times', '1')
    .option(
      '--allow-writes',
      'chat/workflows: allow approved writes inside the synthetic fixture',
      false,
    )
    .option('--keep', 'chat/workflows: leave each fixture in place afterwards', false)
    .option(
      '--max-usd <amount>',
      'stress: stop before total spend could exceed this many USD',
      '10',
    )
    .option(
      '--results <file>',
      'stress: JSON-lines results file; scenarios already in it are skipped',
    )
    .option('--group-pets <ids>', 'stress: three pet ids for group scenarios (slots a, b, c)')
    .option('--mode <mode>', 'stress: single or group scenarios only')
    .option('--batch <n>', 'work: run only this batch (1 to 7) of the scenarios')
    .option('--category <n>', 'work: run only the scenarios of this category')
    .option('--answers-dir <dir>', 'work: save each reply here, for diagnosing a failure')
    .option('--scale-state <file>', 'work: where the long-lived scale fixture is recorded')
    .option(
      '--dry-run',
      'stress: validate every scenario and print the plan and cost estimate; no model call',
      false,
    )
    .option('--no-account-limit', 'stress: do not set the account monthly pet limit for the run')
    .option(
      '--wait-seconds <n>',
      'stress: how long a group write waits for approval before it is scored',
      '90',
    )
    .option('--baseline <file>', 'chat/workflows: compare to a recorded baseline')
    .option('--write-baseline <file>', 'chat/workflows: record the pass counts as a baseline')
    .action((_options: unknown, command: Command) => {
      const options: {
        suite: string;
        scenario?: string;
        case?: string;
        runs: string;
        allowWrites: boolean;
        keep: boolean;
        baseline?: string;
        writeBaseline?: string;
        live?: boolean;
        checkpoint?: string;
        retryFailed?: boolean;
        model?: string;
        apiUrl?: string;
        workspace?: string;
        pet?: string;
        maxUsd?: string;
        results?: string;
        groupPets?: string;
        mode?: string;
        dryRun?: boolean;
        accountLimit?: boolean;
        waitSeconds?: string;
        batch?: string;
        category?: string;
        answersDir?: string;
        scaleState?: string;
      } = command.optsWithGlobals();
      return act(command, (profile, output) => {
        if (options.suite === 'stress') return petEvalStress(profile, options, output);
        if (options.suite === 'work') return petEvalWork(profile, options, output);
        if (options.suite === 'chat' || options.suite === 'workflows') {
          const runs = Number(options.runs);
          if (!Number.isInteger(runs) || runs < 1 || runs > 10)
            throw new Error('--runs must be a whole number from 1 to 10.');
          return petEvalChat(profile, { ...options, suite: options.suite, runs }, output);
        }
        if (options.suite !== 'design')
          throw new Error('Choose --suite design, chat, workflows, stress, or work.');
        return petEval(profile, { ...options, suite: 'design' }, output);
      });
    });
}
