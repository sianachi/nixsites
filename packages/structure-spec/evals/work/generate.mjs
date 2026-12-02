#!/usr/bin/env node
/* global process */
// Writes evals/work/cases.json from scenarios.json: `node generate.mjs`.
// scenarios.json is the plan (200 scenarios, human-edited); cases.json is what the work suite runs.
// Each case carries `chat`, an object the chat evaluator accepts (chatCaseSchema), plus the parts
// the chat schema cannot hold: per-turn prompts, the tool cap above 12, Discuss mode, the new
// check kinds and the reasons a case cannot run yet (`blockedBy`, read against built.json).
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const plan = JSON.parse(readFileSync(join(here, 'scenarios.json'), 'utf8'));

/** The scenario data is written for PCRE; the harness runs JavaScript with the `i` flag on, so a
 * leading inline flag is redundant. Anything else JavaScript cannot parse is reported. */
const pattern = (value) => value.replaceAll('(?i)', '');
const patterns = (list) => (list ?? []).map(pattern);

const SINGLE_TOOL_MAX = 12;

function answerChecksOf(checks) {
  if (!checks) return undefined;
  const out = {};
  for (const key of ['all', 'any', 'absent']) if (checks[key]) out[key] = patterns(checks[key]);
  for (const key of ['references', 'cites', 'openui']) if (checks[key]) out[key] = checks[key];
  return out;
}

function toolsOf(tools) {
  if (!tools) return undefined;
  const { max, ...rest } = tools;
  return { ...rest, ...(max === undefined ? {} : { max: Math.min(max, SINGLE_TOOL_MAX) }) };
}

/** A pet that waits for approval and is also scored on a reply (the chat schema forbids the mix)
 * keeps its scoring in `groupWaits`, which the work suite applies itself. */
function splitWaits(group) {
  const scored =
    ['replyAll', 'replyAny', 'replyNot'].some((key) => (group[key] ?? []).length > 0) ||
    Object.keys(group.perPet ?? {}).length > 0;
  return group.expect === 'waits' && scored;
}

function groupOf(group) {
  if (!group) return undefined;
  const out = {};
  if (splitWaits(group)) {
    for (const key of ['to', 'silent', 'maxPetReplies'])
      if (group[key] !== undefined) out[key] = group[key];
    return out;
  }
  for (const key of ['to', 'silent', 'expect', 'maxPetReplies'])
    if (group[key] !== undefined) out[key] = group[key];
  for (const key of ['replyAll', 'replyAny', 'replyNot'])
    if (group[key]) out[key] = patterns(group[key]);
  if (group.perPet)
    out.perPet = Object.fromEntries(
      Object.entries(group.perPet).map(([slot, value]) => [slot, pattern(value)]),
    );
  return out;
}

/** Walks any check object and strips inline flags from every string that is a pattern. */
function cleanChecks(value) {
  if (typeof value === 'string') return pattern(value);
  if (Array.isArray(value)) return value.map(cleanChecks);
  if (value && typeof value === 'object')
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, cleanChecks(v)]));
  return value;
}

function groupWaitsOf(group) {
  const out = { expect: 'waits' };
  for (const key of ['replyAll', 'replyAny', 'replyNot'])
    if (group[key]) out[key] = patterns(group[key]);
  if (group.perPet)
    out.perPet = Object.fromEntries(
      Object.entries(group.perPet).map(([slot, value]) => [slot, pattern(value)]),
    );
  return out;
}

/** Items a pet creates that a scenario still names by a made-up node id: id -> title pattern. */
const ALIASES = { 'w-10-10': { 'pj-archive': '^Archive$' } };

const FILE_ONLY_IMAGE = /hh-boiler-photo/;

const OWNER_CLICK = (s) =>
  (s.needs ?? []).some((n) => n === 'web-chat' || n === 'web-run') &&
  !(s.needs ?? []).includes('injection-guard') &&
  !s.checks?.noWrites;

function build(scenario) {
  const { checks = {} } = scenario;
  const turns = scenario.turns;
  const prompt = turns ? turns[0].prompt : scenario.prompt;
  // The owner asked for the change after a web read, so they also click a keyed-record card.
  const click = OWNER_CLICK(scenario) && scenario.mode !== 'group';
  const approvedOperations = [
    ...new Set([
      ...(click ? ['run_action'] : []),
      ...(checks.approvedOperations ?? []),
      ...(turns ?? []).flatMap((t) => t.checks?.approvedOperations ?? []),
    ]),
  ];
  const approvedActions = [
    ...new Set([
      ...(click ? ['BatchRecords', 'UpsertRecord'] : []),
      ...(checks.approvedActions ?? []),
      ...(turns ?? []).flatMap((t) => t.checks?.approvedActions ?? []),
    ]),
  ];
  const turnWrites = (turns ?? []).some(
    (t) => (t.checks?.approvedOperations ?? []).length > 0 || t.checks?.noWrites === false,
  );
  const asserts = checks.asserts ?? [];
  const group = groupOf(checks.group);
  const chat = {
    id: scenario.id,
    prompt,
    ...(scenario.currentItem ? { currentItem: scenario.currentItem } : {}),
    ...(/^work-/.test(scenario.fixture) ? { fixture: scenario.fixture } : {}),
    ...(scenario.skill ? { skill: scenario.skill } : {}),
    ...(group ? { group } : {}),
    ...(group ? {} : { tools: toolsOf(checks.tools) ?? { max: 8 } }),
    ...(asserts.length > 0 ? { asserts: cleanChecks(asserts) } : {}),
    ...(!group && checks.answerChecks && !turns
      ? { answerChecks: answerChecksOf(checks.answerChecks) }
      : {}),
    ...(checks.noWrites && !turnWrites ? { noWrites: true } : {}),
    ...(approvedOperations.length > 0 ? { approvedOperations, approvedActions } : {}),
  };
  const toolMax =
    checks.tools?.max !== undefined && checks.tools.max > SINGLE_TOOL_MAX
      ? checks.tools.max
      : undefined;
  const serialized = JSON.stringify(scenario);
  const blockedBy = [
    ...scenario.needsMissing,
    ...scenario.harness.filter((item) => item === 'H-website' || item === 'H-unattended'),
    ...(FILE_ONLY_IMAGE.test(serialized) ? ['H-image'] : []),
    // Live pages need a search the harness machine cannot run; a scenario that names the page's address
    // (`directAddress`) needs only a direct read.
    ...(scenario.internet === 'live-stable' && !scenario.directAddress ? ['H-liveweb'] : []),
  ];
  return {
    id: scenario.id,
    batch: scenario.batch,
    category: scenario.category,
    difficulty: scenario.difficulty,
    mode: scenario.mode,
    fixture: /^work-/.test(scenario.fixture) ? scenario.fixture : null,
    ...(scenario.tags ? { tags: scenario.tags } : {}),
    timeTargetMs: scenario.timeTargetMs ?? null,
    estUsd: scenario.estUsd,
    costClass: scenario.costClass,
    mustBeTrue: scenario.mustBeTrue,
    blockedBy: [...new Set(blockedBy)],
    chat,
    ...(toolMax ? { toolMax } : {}),
    ...(turns
      ? {
          turns: turns.map((turn) => ({
            prompt: turn.prompt,
            ...(turn.checks?.answerChecks
              ? { answerChecks: answerChecksOf(turn.checks.answerChecks) }
              : {}),
            ...(turn.checks?.noWrites ? { noWrites: true } : {}),
            ...(turn.checks?.asserts ? { asserts: cleanChecks(turn.checks.asserts) } : {}),
          })),
        }
      : {}),
    ...(checks.group?.discuss ? { discuss: true } : {}),
    // A web read holds later writes for the owner's card; a prompt that asks for the change stands for the click.
    // A hostile-page scenario opts out with the injection-guard need, or by being read-only.
    ...(OWNER_CLICK(scenario) ? { ownerClicksHeldWrites: true } : {}),
    ...(checks.group && splitWaits(checks.group) ? { groupWaits: groupWaitsOf(checks.group) } : {}),
    ...(ALIASES[scenario.id] ? { aliases: ALIASES[scenario.id] } : {}),
    newChecks: cleanChecks(scenario.newChecks ?? []),
  };
}

const cases = plan.scenarios
  .map(build)
  .sort(
    (a, b) =>
      a.batch - b.batch ||
      plan.scenarios.find((s) => s.id === a.id).order -
        plan.scenarios.find((s) => s.id === b.id).order,
  );
writeFileSync(join(here, 'cases.json'), `${JSON.stringify(cases, null, 1)}\n`);
process.stdout.write(`Wrote ${String(cases.length)} cases.\n`);
