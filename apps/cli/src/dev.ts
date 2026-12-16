#!/usr/bin/env -S node --experimental-strip-types
/**
 * `nixctl` plus the tools for working on Nix itself: `pet eval` and `stress`. Run from a checkout;
 * nothing `bin.ts` loads may import this.
 */
import type { Command } from 'commander';
import { registerEvalCommands } from './commands/register-eval.ts';
import { registerStressCommands } from './commands/register-stress.ts';
import { act, buildProgram } from './index.ts';
import { printError } from './output.ts';

export function buildDevProgram(): Command {
  const program = buildProgram();
  registerEvalCommands(program, act);
  registerStressCommands(program, act);
  return program;
}

// Run only when invoked as the binary, not when imported by a test.
if (process.argv[1] !== undefined && import.meta.url === `file://${process.argv[1]}`) {
  buildDevProgram()
    .parseAsync(process.argv)
    .catch((error: unknown) => {
      process.exitCode = printError(error);
    });
}
