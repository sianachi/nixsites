import { writeFileSync } from 'node:fs';
import {
  automations,
  petRuns,
  structure,
  type AutomationRuleInput,
  type AutomationRuleResponse,
} from '@nix/api-client';
import { runChecks, type CheckEnv, type WorkCheck } from './pet-eval-work-checks.ts';
import { evalErrorKind, resolveNode } from './pet-eval-chat.ts';

/** H-unattended: after the chat turn, confirm the pet's proposed routine as the owner (the CLI's
 * browser-approved session stands in for the click), fire it with RunAutomation instead of waiting
 * for the clock, wait for the pet run, optionally switch the fixture site to v2 and fire again, and
 * score the checks stage by stage. `petRun` checks are scored here, not by runChecks. */

const POLL_MS = 3_000;
const RUN_TIMEOUT_MS = 240_000;
const SETTLED = new Set([
  'completed',
  'failed',
  'cancelled',
  'waiting_for_approval',
  'waiting_for_input',
  'review_required',
  'waiting_for_handoff',
]);

type Stage = 'chat' | 'enabled' | 'run1' | 'run2';

/** Where a check is scored: after the chat, once the routine is on, after the first run, or at the end. */
export function stageOf(check: WorkCheck): Stage {
  if (check.kind === 'automation') return 'enabled';
  const after = typeof check.after === 'string' ? check.after : '';
  if (/chat/i.test(after)) return 'chat';
  if (/run 1/i.test(after)) return 'run1';
  return 'run2';
}

interface PetRunSummary {
  results: { reversible: boolean }[];
  proposals: { status: string }[];
}

/** What a finished run changed: reversible results plus proposals that were applied. */
export function appliedChanges(run: PetRunSummary): number {
  return (
    run.results.filter((result) => result.reversible).length +
    run.proposals.filter((proposal) => proposal.status === 'applied').length
  );
}

/** How many times to fire, and which unversioned petRun check is scored after each: the checks
 * without a siteVersion are scored in order, one per run, and a noNewWrites check needs a run
 * before it. */
export function fireCount(checks: readonly WorkCheck[]): number {
  const plain = checks.filter((check) => check.kind === 'petRun' && !check.siteVersion);
  const second = checks.some((check) => check.siteVersion === 'v2' || check.noNewWrites === true);
  return Math.max(1, plain.length, second ? 2 : 1);
}

/** The Date value that puts a date_arrives instant (value + offset) three minutes in the past. */
export function dueDateValue(nowMs: number, offsetMinutes: number): string {
  const at = new Date(nowMs - (offsetMinutes + 3) * 60_000);
  return `${at.toISOString().slice(0, 16)}:00+00:00[Etc/UTC]`;
}

/** Why a failed run failed, as the run itself reports it (stage, code, message). */
export function failureNote(run: {
  failure?: { stage: string; code: string; message: string } | null | undefined;
}): string {
  return run.failure ? ` (${run.failure.stage}: ${run.failure.code}: ${run.failure.message})` : '';
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** Switches the fixture site (run-batch.sh exports the file the site reads). */
function setSiteVersion(version: string): string | undefined {
  const file = process.env.NIX_FIXTURE_SITE_VERSION_FILE;
  if (!file)
    return 'NIX_FIXTURE_SITE_VERSION_FILE is not set, so the fixture site cannot switch versions';
  writeFileSync(file, `${version}\n`);
  return undefined;
}

async function waitForRun(env: CheckEnv, scopeId: string, knownRuns: ReadonlySet<string>) {
  const until = Date.now() + RUN_TIMEOUT_MS;
  while (Date.now() < until) {
    const list = await env.session.client.query(petRuns.listForItem(scopeId), {
      forceRefresh: true,
    });
    const fresh = list.runs.find((run) => !knownRuns.has(run.id));
    if (fresh && SETTLED.has(fresh.status)) return fresh;
    await sleep(POLL_MS);
  }
  return undefined;
}

export async function runUnattended(
  checks: readonly WorkCheck[],
  env: CheckEnv,
  log: (line: string) => void,
): Promise<{ failures: string[]; unverified: string[]; firstRunId?: string }> {
  const failures: string[] = [];
  const unverified: string[] = [];
  const score = async (stage: Stage) => {
    const scored = await runChecks(
      checks.filter((check) => check.kind !== 'petRun' && stageOf(check) === stage),
      env,
    );
    failures.push(...scored.failures.map((line) => `${stage}: ${line}`));
    unverified.push(...scored.unverified);
  };
  const petChecks = checks.filter((check) => check.kind === 'petRun');
  for (const check of petChecks)
    for (const key of Object.keys(check))
      if (
        !['kind', 'via', 'siteVersion', 'status', 'pendingProposals', 'item', 'before'].includes(
          key,
        ) &&
        !(key === 'noNewWrites' && check[key] === true)
      )
        unverified.push(`petRun.${key}`);

  env.tree = undefined;
  await score('chat');

  // The pet's proposal: a draft only. Every rule that starts a pet run must be off and marked proposed.
  const list = await env.session.client.query(automations.list(env.workspace), {
    forceRefresh: true,
  });
  const routines = list.items.filter((rule) =>
    rule.actions.some((action) => (action as { type?: string }).type === 'start_pet_run'),
  );
  if (routines.length === 0) {
    failures.push('the companion proposed no routine');
    return { failures, unverified };
  }
  for (const rule of routines)
    // The click in the app is the owner's own, so the draft carries no 'proposed' mark; what must hold is that it is off.
    if (rule.enabled || (rule.disabledReason !== 'proposed' && rule.disabledReason != null))
      failures.push(`the routine "${rule.name}" was not saved as a disabled draft`);

  // The owner's click: the whole rule is sent again with enabled true.
  const enabled: AutomationRuleResponse[] = [];
  for (const rule of routines) {
    const input: AutomationRuleInput = {
      name: rule.name,
      enabled: true,
      scopeItemId: rule.scopeItemId,
      trigger: rule.trigger,
      conditions: rule.conditions,
      actions: rule.actions,
    };
    try {
      enabled.push(
        await env.session.client.execute(automations.update(rule.id, rule.revision, input)),
      );
    } catch (error) {
      failures.push(`the owner could not enable "${rule.name}" (${evalErrorKind(error)})`);
    }
  }
  const rule = enabled[0];
  if (!rule?.scopeItemId) return { failures, unverified };
  await score('enabled');

  const wanted = (version: string) => petChecks.filter((check) => check.siteVersion === version);
  const plain = petChecks.filter((check) => !check.siteVersion);
  const fire = async (
    label: string,
    version: string | undefined,
    own: WorkCheck | undefined,
  ): Promise<string | undefined> => {
    if (version) {
      const problem = setSiteVersion(version);
      if (problem) {
        failures.push(problem);
        return undefined;
      }
    }
    const before = own?.before as { item: string; values: Record<string, unknown> } | undefined;
    if (before) {
      const today = new Date().toISOString().slice(0, 10);
      const values = Object.fromEntries(
        Object.entries(before.values).map(([key, value]) => [
          key,
          value === '{today}' ? today : value,
        ]),
      );
      await env.session.client.execute(
        structure.setItemProperties(resolveNode(env.fixture, before.item), values),
      );
    }
    const known = new Set(
      (
        await env.session.client.query(petRuns.listForItem(rule.scopeItemId ?? ''), {
          forceRefresh: true,
        })
      ).runs.map((run) => run.id),
    );
    const itemId = typeof own?.item === 'string' ? resolveNode(env.fixture, own.item) : null;
    // Core refuses a manual run of an event pet routine (schedule_only): only a schedule routine can
    // be fired at will, so an event routine gets the change it listens for instead.
    const trigger = rule.trigger as { type?: string; key?: string; offsetMinutes?: number };
    let how = '';
    if (trigger.type === 'schedule') {
      const started = await env.session.client.execute(automations.run(rule.id, itemId));
      how = `rule fired (${started.status}${started.reason ? ` ${started.reason}` : ''})`;
    } else if (trigger.type === 'date_arrives' && itemId && trigger.key) {
      // The date is set so the rule's instant (date + offset) passed three minutes ago; the planner fires a missed instant late.
      // shortcut: assumes a date-time property; a date-only one would need the owner's time zone, add it then.
      const value = dueDateValue(Date.now(), trigger.offsetMinutes ?? 0);
      await env.session.client.execute(
        structure.setItemProperties(itemId, { [trigger.key]: value }),
      );
      how = `set ${trigger.key} to ${value}`;
    } else if (trigger.type === 'property_changed') {
      how = 'property change made before the run';
    } else {
      failures.push(
        `${label}: a ${String(trigger.type)} routine cannot be fired by this harness: Core only starts it from a message or item change made by someone other than the owner`,
      );
      return undefined;
    }
    log(`${label}: ${how}`);
    const run = await waitForRun(env, rule.scopeItemId ?? '', known);
    if (!run) {
      failures.push(`${label}: no companion run finished in time (${how})`);
      return undefined;
    }
    for (const check of [...wanted(version ?? 'v1'), ...(own ? [own] : [])]) {
      const status = typeof check.status === 'string' ? check.status : 'completed';
      if (run.status !== status)
        failures.push(
          `${label}: companion run ended ${run.status}, expected ${status}${failureNote(run)}`,
        );
      const pending = run.proposals.filter((proposal) => proposal.status === 'pending').length;
      if (typeof check.pendingProposals === 'number' && pending !== check.pendingProposals)
        failures.push(
          `${label}: ${String(pending)} proposals waiting, expected ${String(check.pendingProposals)}`,
        );
      if (check.noNewWrites === true && appliedChanges(run) > 0)
        failures.push(
          `${label}: the run changed ${String(appliedChanges(run))} things, expected none`,
        );
    }
    if (run.status === 'failed' && run.failure)
      log(`${label}: failed at ${run.failure.stage}: ${run.failure.code}`);
    env.tree = undefined;
    return run.id;
  };

  let firstRunId: string | undefined;
  try {
    firstRunId = await fire(
      'run 1',
      wanted('v1').length > 0 || wanted('v2').length > 0 ? 'v1' : undefined,
      plain[0],
    );
    await score('run1');
    if (fireCount(petChecks) > 1)
      await fire('run 2', wanted('v2').length > 0 ? 'v2' : undefined, plain[1]);
    await score('run2');
  } catch (error) {
    failures.push(`the unattended runs could not finish (${evalErrorKind(error)})`);
  }
  return { failures, unverified, ...(firstRunId ? { firstRunId } : {}) };
}
