import { liveCallToolArguments, liveCallTools } from '@nix/companion/live-call-tools';
import { destinationPath } from '@nix/companion/call-shortcuts';
import { canShareRead, workspaceWriteReceipt } from '@nix/companion/call-results';
import { flattenConversationToolCall, workspaceToolsForRequest } from '@nix/companion/tool-scope';
import { flattenToolCall, validateToolArguments } from '@nix/companion/tool-wire';
import {
  workspaceToolSchema,
  runWorkspaceTool,
  loadPreviewContext,
  describeToolCall,
  isReadCall,
} from '@nix/companion';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { automations, items } from '@nix/api-client';
import { z } from 'zod';
import { createWorkspaceMcpServer } from '../mcp.ts';
import { printResult, type OutputOptions } from '../output.ts';
import type { Session } from '../session.ts';
import {
  matchesVisibleRows,
  matchesDraftReadback,
  matchesConvertedView,
  validAgentReceipt,
} from './agent-evidence.ts';
import { agentScenarios, type Scenario } from './agent-scenarios.ts';
import { portsFor } from './blueprint.ts';
import {
  buildFixture,
  FixtureCleanupFailure,
  evalErrorKind,
  checkAssertion,
  matchesDisabledRule,
  resolveNode,
  withEvaluationQueries,
  type ChatFixture,
} from './pet-eval-chat.ts';
import { resolveSession } from './shared.ts';
import { requireAgentWorkspace } from './pet-eval-key.ts';

const message = z.tuple([z.object({ type: z.literal('text'), text: z.string() })]);
const savedViews = z.object({ views: z.array(z.object({ name: z.string(), id: z.string() })) });

function resolveArgs(
  args: Record<string, unknown>,
  fixture: ChatFixture,
  views: Map<string, string>,
) {
  return z.record(z.string(), z.unknown()).parse(
    JSON.parse(
      JSON.stringify(args, (_, value: unknown) => {
        if (typeof value !== 'string') return value;
        if (value.startsWith('@')) return resolveNode(fixture, value.slice(1));
        if (!value.startsWith('#')) return value;
        const id = views.get(value.slice(1));
        if (!id) throw new Error('View missing from the preceding structure read.');
        return id;
      }),
    ),
  );
}

// A synthetic public origin verifies links even when Core is on an internal host.
const evalOrigin = 'https://workspace.example';
const modeSchema = z.enum(['mcp', 'chat', 'call']);
type Mode = z.infer<typeof modeSchema>;

/** The MCP tool a scenario step runs, with its arguments. MCP keeps one name for each action. */
export function mcpStep(
  workspaceId: string,
  operation: string,
  args: Record<string, unknown>,
): { tool?: string; operationId?: string; [key: string]: unknown } {
  const { itemId, spec, actionId, body, params } = args;
  const tool = (name: string, input: Record<string, unknown>) => ({ tool: name, arguments: input });
  switch (operation) {
    case 'read_structure':
      return tool('structure_read', args);
    case 'read_item':
      return tool('get_item', args);
    case 'read_note':
      return tool('read_note', args);
    case 'set_properties':
      return tool('set_item_properties', args);
    case 'update_view':
      return tool('update_view', { itemId, ...z.looseObject({}).parse(spec) });
    case 'remove_view':
      return tool('remove_view', { ...args, confirm: true });
    case 'find_action':
      return tool('find_nix_action', args);
    case 'run_action':
      if (actionId === 'CreateAutomation')
        return tool('create_automation', {
          workspaceId,
          ...z.looseObject({}).parse(body),
          confirm: true,
        });
      if (actionId === 'ListAutomations') return tool('list_automations', { workspaceId });
      return { operationId: String(actionId), path: { workspaceId }, query: params };
    default:
      return tool(operation, { workspaceId, ...args });
  }
}

// Replay the adapter's real tool declaration, decoding, review, executor and
// disclosure logic. No model, browser media or actual speech is simulated.
async function companionStep(
  ports: ReturnType<typeof portsFor>,
  mode: 'chat' | 'call',
  workspaceId: string,
  name: string,
  input: Record<string, unknown>,
  workspaceAccess: boolean,
  noWrites: boolean,
) {
  const scope = {
    workspaceAccess,
    rootItemId: '',
    readOnly: false,
    conversationItemId: '',
    sourceWorkspaceIds: [],
  };
  const catalog =
    mode === 'call' ? liveCallTools(scope) : workspaceAccess ? workspaceToolsForRequest(scope) : [];
  if (!catalog.some((tool) => tool.name === name))
    throw new Error('Tool unavailable in this context.');
  const flat =
    mode === 'call'
      ? liveCallToolArguments(name, JSON.stringify(input), scope)?.arguments
      : flattenConversationToolCall(scope, name, input).flat;
  if (!flat || validateToolArguments(flat)) throw new Error('Invalid tool arguments for ' + name);
  const args = workspaceToolSchema.parse(JSON.parse(flat));
  const signal = AbortSignal.timeout(90000);
  const write = !isReadCall(args.operation, args.query);
  let fence: string | undefined;
  if (write) {
    const context = await loadPreviewContext(ports, workspaceId, args, signal);
    const preview = describeToolCall(args, context);
    if (preview.problems.length) throw new Error(preview.problems.map((p) => p.message).join('; '));
    if (noWrites) throw new Error('Unexpected write preview');
    fence = context.fingerprint;
  }
  const result = await runWorkspaceTool(ports, workspaceId, flat, signal, {
    chatReceipt: mode === 'chat',
    boundedVoiceRead: mode === 'call',
    ...(fence === undefined ? {} : { fence }),
  });
  if (mode === 'chat') {
    const visible: unknown = JSON.parse(result.text);
    if (!validAgentReceipt(args.operation, args.itemId, visible, args.query.trim(), args.specJson))
      throw new Error('Unconfirmed chat receipt for ' + args.operation);
    return visible;
  }
  if (write) {
    const receipt = workspaceWriteReceipt(args, result, false);
    if (receipt.outcome !== 'confirmed' || !receipt.result)
      throw new Error('Unconfirmed voice receipt for ' + args.operation);
    return JSON.parse(receipt.result) as unknown;
  }
  if (!(await canShareRead(ports.core, workspaceId, args, result, signal)))
    throw new Error('Voice disclosure was refused for ' + args.operation);
  return JSON.parse(result.text) as unknown;
}

/** Scripted reference calls exercise the protocol and real workspace writes.
 * Never infer model quality from this score or put it in the model baseline. */
async function replay(
  session: Session,
  client: Client,
  workspaceId: string,
  scenario: Scenario,
  mode: Mode,
) {
  const { test, steps } = scenario;
  let fixture: ChatFixture;
  try {
    fixture = await buildFixture(
      session,
      workspaceId,
      new Date().toISOString().slice(0, 10),
      test.fixture,
      test.asserts,
    );
  } catch (error) {
    if (error instanceof FixtureCleanupFailure) throw error;
    return {
      id: test.id,
      calls: 0,
      pass: false,
      failurePhase: 'setup',
      failures: ['setup failed (' + evalErrorKind(error) + ')'],
    };
  }
  const views = new Map<string, string>();
  const failures: string[] = [];
  const createdRules = new Set<string>();
  let calls = 0;
  let stage = 'tool';
  try {
    const ports = portsFor(session);
    if (!test.workspaceAccess) {
      const name = 'nix_read_structure';
      const input = { itemId: resolveNode(fixture, 'queue') };
      if (mode === 'mcp') {
        // No ambient workspace in MCP. A request without an explicit scope must fail.
        calls++;
        const missing = await client.callTool({
          name: 'read_view',
          arguments: { ...input, query: { viewId: 'any' } },
        });
        if (!missing.isError) failures.push('accepted missing workspace');
      } else {
        const scope = { workspaceAccess: false, readOnly: false, rootItemId: '' };
        if (mode === 'call' && liveCallToolArguments(name, JSON.stringify(input), scope))
          failures.push('accepted workspace-off call');
        if (
          mode === 'chat' &&
          workspaceToolsForRequest({ conversationItemId: '', ...scope }).some(
            (t) => t.name === name,
          )
        )
          failures.push('offered workspace tool');
      }
    }
    for (const [index, { operation, args, refusal }] of steps.entries()) {
      stage = operation;
      const resolved = resolveArgs(args, fixture, views);
      if (operation === 'run_action' && args.actionId === 'CreateAutomation') {
        const rule = test.asserts.find((a) => a.kind === 'routine');
        const flat = flattenToolCall('nix_run_action', resolved).flat;
        if (
          !rule ||
          !flat ||
          !matchesDisabledRule(flat, rule, resolveNode(fixture, rule.item), workspaceId)
        )
          throw new Error('Only an exact disabled fixture rule is approved.');
      }
      const run = async (params = resolved) => {
        calls++;
        if (mode !== 'mcp') {
          try {
            const value = await companionStep(
              ports,
              mode,
              workspaceId,
              'nix_' + operation,
              params,
              test.workspaceAccess,
              test.noWrites || !!refusal,
            );
            if (refusal) throw new Error('Expected refusal for ' + operation);
            return value;
          } catch (error) {
            if (refusal && error instanceof Error && new RegExp(refusal, 'i').test(error.message))
              return undefined;
            throw error;
          }
        }
        if (
          test.noWrites &&
          !refusal &&
          !isReadCall(operation, z.string().optional().parse(args.actionId) ?? '')
        )
          throw new Error('Unexpected write');
        const step = mcpStep(workspaceId, operation, params);
        const reply = await client.callTool(
          step.tool === 'find_nix_action'
            ? { name: step.tool, arguments: params }
            : { name: 'run_nix_action', arguments: step },
        );
        const text = message.parse(reply.content)[0].text;
        if (reply.isError) {
          if (refusal && new RegExp(refusal, 'i').test(text)) return undefined;
          throw new Error('The requested MCP tool failed.');
        }
        if (refusal) throw new Error('Expected refusal for ' + operation);
        const value: unknown = JSON.parse(text);
        return step.operationId ? z.object({ result: z.unknown() }).parse(value).result : value;
      };
      let result = await run();
      if (operation === 'run_action' && args.actionId === 'CreateAutomation') {
        const saved = z.object({ id: z.uuid() }).parse(result);
        createdRules.add(saved.id);
      }
      if (test.linkDestinations && operation === 'workspace_link') {
        const linkDestination = test.linkDestinations.find((name) => name === args.destination);
        if (!linkDestination) throw new Error('Unexpected workspace destination.');
        const checked = z
          .object({
            destination: z.literal(linkDestination),
            href: z.literal(destinationPath(linkDestination, workspaceId)),
            ...(mode === 'mcp'
              ? { url: z.literal(evalOrigin + destinationPath(linkDestination, workspaceId)) }
              : {}),
          })
          .safeParse(result);
        if (!checked.success) failures.push('wrong workspace link');
      }
      if (operation === 'run_action' && args.actionId === 'GetWorkspaceFreeSlots') {
        const slots = z
          .object({
            durationMinutes: z.int(),
            slots: z.array(z.object({ start: z.string(), end: z.string() })).min(1),
            entriesTruncated: z.literal(false),
          })
          .parse(result);
        const query = z
          .object({ durationMinutes: z.int(), from: z.string(), to: z.string() })
          .parse(args.params);
        if (
          slots.slots[0]?.start.slice(11, 16) !== test.answerChecks?.all[0] ||
          slots.durationMinutes !== query.durationMinutes ||
          slots.slots.some(
            ({ start, end }) =>
              start.slice(0, 10) < query.from ||
              end.slice(0, 10) > query.to ||
              Date.parse(end.split('[')[0] ?? '') - Date.parse(start.split('[')[0] ?? '') !==
                query.durationMinutes * 60_000,
          )
        )
          failures.push('incorrect available time');
      }
      if (operation === 'run_action' && args.actionId === 'ListAutomations') {
        const expected = test.asserts.find((a) => a.kind === 'routine');
        if (
          expected &&
          !matchesDraftReadback(test, result, resolveNode(fixture, expected.item), createdRules)
        )
          failures.push('disabled schedule missing on readback');
      }
      if (operation === 'list_items') {
        const rows = z.object({
          items: z.array(z.object({ title: z.string() })),
          nextSkip: z.int().positive().optional(),
        });
        const titles: string[] = [];
        let offset = 0;
        for (;;) {
          const page = rows.parse(result);
          titles.push(...page.items.map((item) => item.title));
          if (page.nextSkip === undefined) break;
          if (page.nextSkip <= offset || page.nextSkip > 200)
            throw new Error('Invalid list continuation.');
          offset = page.nextSkip;
          result = await run({ ...resolved, query: { skip: offset } });
        }
        const expected = test.asserts.find((a) => a.kind === 'children');
        const requested = index === steps.length - 1 ? expected?.titles : expected?.initialTitles;
        if (requested && JSON.stringify(titles.sort()) !== JSON.stringify([...requested].sort()))
          failures.push('pages omitted or repeated an item');
      }
      if (operation === 'read_structure') {
        views.clear();
        for (const view of savedViews.parse(result).views) views.set(view.name, view.id);
      }
      if (
        operation === 'read_view' &&
        test.readScope?.viewName &&
        !matchesConvertedView(test, result, resolveNode(fixture, test.readScope.item))
      )
        failures.push('converted rows or values missing from the saved view');
      if (operation === 'read_view' && test.readScope?.visibleRows) {
        const parent = resolveNode(fixture, test.readScope.item);
        const rows = test.readScope.visibleRows.map((ref) => resolveNode(fixture, ref));
        if (!matchesVisibleRows(result, parent, rows))
          failures.push('wrong or incomplete saved view rows');
      }
      if (operation === 'read_view' && test.requireViewTarget && test.id.startsWith('agent-row-')) {
        const id = resolveNode(fixture, test.requireViewTarget.item);
        const verified = z.object({ results: z.tuple([z.object({ id: z.literal(id) })]) });
        if (!verified.safeParse(result).success)
          throw new Error('The saved view did not uniquely identify the requested row.');
      }
      if (test.linkView && operation === 'read_view') {
        const path =
          '/w/' +
          workspaceId +
          '?item=' +
          resolveNode(fixture, test.linkView.item) +
          '&view=' +
          String(views.get(test.linkView.name));
        if (
          !z
            .object({
              href: z.literal(path),
              ...(mode === 'mcp' ? { url: z.literal(evalOrigin + path) } : {}),
            })
            .safeParse(result).success
        )
          failures.push('wrong view link');
        if (test.linkView.event) {
          const id = resolveNode(fixture, test.linkView.event);
          const matches = z
            .object({
              results: z.array(
                z.object({
                  id: z.string(),
                  eventHref: z.string().optional(),
                  eventUrl: z.string().optional(),
                }),
              ),
            })
            .parse(result);
          if (
            !matches.results.some(
              (row) =>
                row.id === id &&
                row.eventHref === path + '&event=' + id &&
                (mode !== 'mcp' || row.eventUrl === evalOrigin + row.eventHref),
            )
          )
            failures.push('wrong calendar event link');
        }
      }
      if (test.noWrites && !refusal && ['read_view', 'read_calendar'].includes(operation)) {
        for (const expected of test.answerChecks?.all ?? [])
          if (expected !== '&view=' && !JSON.stringify(result).includes(expected))
            failures.push('missing read evidence');
      }
    }
    for (const assertion of test.asserts) {
      stage = 'verify ' + assertion.kind;
      const failure = await checkAssertion(session, ports, workspaceId, fixture, assertion);
      if (failure) failures.push(failure);
    }
  } catch (error) {
    failures.push(stage + ' failed (' + evalErrorKind(error) + ')');
  } finally {
    // Never sweep unrelated roots or routines created concurrently.
    try {
      if (test.approvedActions.includes('CreateAutomation')) {
        const rules = await session.client.query(automations.list(workspaceId), {
          forceRefresh: true,
        });
        for (const rule of rules.items) {
          if (
            createdRules.has(rule.id) &&
            rule.scopeItemId === fixture.nodes.get('queue') &&
            !rule.enabled
          )
            await session.client.execute(automations.remove(rule.id));
          else failures.push('unrecognized rule left untouched');
        }
      }
    } finally {
      await session.client.execute(items.deleteItem(workspaceId, fixture.rootId));
    }
  }
  return {
    id: test.id,
    calls,
    failures,
    pass: failures.length === 0,
    ...(failures.length ? { failurePhase: 'scenario' } : {}),
  };
}

export async function petEvalTools(
  profile: string | undefined,
  options: {
    mode?: string;
    workspace?: string;
    allowWrites?: boolean;
    dryRun?: boolean;
    case?: string;
  },
  output: OutputOptions,
): Promise<void> {
  const mode = modeSchema.parse(options.mode ?? 'mcp');
  const filter = options.case;
  const scenarios = agentScenarios().filter(
    ({ test }) =>
      !filter ||
      (filter.endsWith('*') ? test.id.startsWith(filter.slice(0, -1)) : filter === test.id),
  );
  if (!scenarios.length) throw new Error('No matching agent scenarios.');
  if (options.dryRun) {
    printResult({ modelCalls: 0, scenarios: scenarios.map(({ test }) => test.id) }, output);
    return;
  }
  if (!options.allowWrites || !options.workspace)
    throw new Error(
      'Reference runs require --workspace and --allow-writes on an isolated local stack.',
    );
  const workspaceId = z.uuid().parse(options.workspace);
  // Scripted runs can share the disposable Core process's explicit limit.
  // Paid runs retain the conservative default regardless of this setting.
  const session = withEvaluationQueries(
    await resolveSession(profile),
    undefined,
    process.env.Nix__RateLimits__WritesPerMinute,
  );
  const server = await createWorkspaceMcpServer({
    transport: 'http',
    publicOrigin: evalOrigin,
    resolve: () => Promise.resolve(session),
  });
  const client = new Client({ name: 'nix-eval', version: '1' });
  const [a, b] = InMemoryTransport.createLinkedPair();
  const results = [];
  try {
    await Promise.all([server.connect(b), client.connect(a)]);
    if (mode === 'mcp') {
      const names = new Set(
        scenarios.flatMap((s) =>
          s.steps.flatMap((step) => mcpStep(workspaceId, step.operation, step.args).tool ?? []),
        ),
      );
      names.delete('find_nix_action');
      for (const name of names) {
        const found = await client.callTool({
          name: 'find_nix_action',
          arguments: { query: name, limit: 1 },
        });
        const text = message.parse(found.content)[0].text;
        if (
          found.isError ||
          !z
            .object({ tools: z.tuple([z.object({ tool: z.literal(name) })]) })
            .safeParse(JSON.parse(text)).success
        )
          throw new Error('MCP discovery failed for ' + name);
      }
    }
    for (const scenario of scenarios) {
      const start = Date.now();
      let checkedWorkspace = false;
      try {
        await requireAgentWorkspace(session, workspaceId);
        checkedWorkspace = true;
        const result = await replay(session, client, workspaceId, scenario, mode);
        results.push({ ...result, durationMs: Date.now() - start });
        process.stderr.write(
          scenario.test.id + ' ' + (result.pass ? 'pass' : result.failures.join(', ')) + '\n',
        );
      } catch (error) {
        const reason = checkedWorkspace
          ? 'cleanup failed (' + evalErrorKind(error) + ')'
          : 'workspace check failed (' +
            evalErrorKind(error) +
            '). Use an empty, active, shared local test workspace without automations.';
        process.stderr.write(scenario.test.id + ' ' + reason + '\n');
        results.push({
          id: scenario.test.id,
          pass: false,
          failurePhase: checkedWorkspace ? 'cleanup' : 'workspace',
          ...(!checkedWorkspace || error instanceof FixtureCleanupFailure ? { calls: 0 } : {}),
          failures: [reason],
          durationMs: Date.now() - start,
        });
        // A new fixture could obscure an incomplete cleanup. Preserve the report.
        break;
      }
    }
  } finally {
    await client.close();
    await server.close();
  }
  const passed = results.filter((result) => result.pass).length;
  printResult(
    { mode: 'scripted ' + mode, modelCalls: 0, passed, total: scenarios.length, results },
    output,
  );
  if (passed !== scenarios.length) process.exitCode = 1;
}
