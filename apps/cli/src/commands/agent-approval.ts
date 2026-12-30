import { z } from 'zod';
import { viewSetupSpecSchema, type ChatCase } from '@nix/structure-spec';
import { parseWorkspaceCall } from '@nix/companion/call-results';
import { isRecord, parseObject } from '@nix/companion/tool-json';

// Automatic approvals for this suite cover static views of fixture rows.
// In particular, no custom program, source on another item or default switch.
const staticViews = new Set([
  'list',
  'board',
  'sheet',
  'gallery',
  'timeline',
  'calendar',
  'outline',
]);
const viewSettings = new Set([
  'kind',
  'name',
  'columns',
  'groupBy',
  'groupOrder',
  'cardSize',
  'date',
  'endDate',
  'sortBy',
  'sortDescending',
  'mode',
]);

export type WriteScopeViolation =
  | 'invalid tool arguments'
  | 'no write access'
  | 'operation'
  | 'item'
  | 'properties'
  | 'view'
  | 'view patch'
  | 'entry format or count'
  | 'entry fields'
  | 'view setup format'
  | 'view count'
  | 'view kind'
  | 'view settings'
  | 'field definitions'
  | 'row view target';

// The case may approve a change to one item without approving every writable
// field on it. Leave values to the saved-state assertions so a wrong answer
// fails normally, without telling the agent which answer the grader expects.
// Only fixed reasons may reach a metered receipt. Arguments, schema errors
// and even field names may contain model or workspace content.
export function writeScopeViolation(
  raw: string,
  test: ChatCase,
  itemId: string,
  viewId?: string,
): WriteScopeViolation | undefined {
  const args = parseWorkspaceCall(raw);
  const scope = test.writeScope;
  if (!args) return 'invalid tool arguments';
  if (!scope || !itemId || test.noWrites || !test.workspaceAccess) return 'no write access';
  if (!test.tools.requireSuccessful.some((entry) => entry.split('|').includes(args.operation)))
    return 'operation';
  if ((args.operation === 'create_entries' ? args.parentId : args.itemId) !== itemId) return 'item';
  const keys = scope.keys ?? [];
  const allowedKeys = (fields: unknown) =>
    isRecord(fields) && Object.keys(fields).every((key) => keys.includes(key));
  const spec = parseObject(args.specJson);
  switch (args.operation) {
    case 'set_properties':
      return allowedKeys(parseObject(args.propertiesJson)) ? undefined : 'properties';
    case 'remove_view':
      return viewId && spec?.viewId === viewId ? undefined : 'view';
    case 'update_view':
      if (!viewId || spec?.viewId !== viewId) return 'view';
      return allowedKeys(spec.patch) ? undefined : 'view patch';
    case 'create_entries': {
      const entries = z
        .strictObject({
          entries: z
            .array(
              z.strictObject({
                title: z.string(),
                values: z.record(z.string(), z.unknown()).optional(),
              }),
            )
            .min(1)
            .max(25),
        })
        .safeParse(spec);
      if (!entries.success) return 'entry format or count';
      return entries.data.entries.every((entry) => allowedKeys(entry.values ?? {}))
        ? undefined
        : 'entry fields';
    }
    case 'add_view': {
      const addition = viewSetupSpecSchema.safeParse(spec);
      if (!addition.success) return 'view setup format';
      if (addition.data.views.length !== 1) return 'view count';
      const [view] = addition.data.views;
      if (!view || !staticViews.has(view.kind)) return 'view kind';
      if (!Object.keys(view).every((key) => viewSettings.has(key))) return 'view settings';
      const fields = addition.data.fields ?? [];
      return fields.length <= keys.length &&
        fields.every((field) => {
          const key = field.label.toLowerCase();
          return (
            field.type === 'number' &&
            keys.includes(key) &&
            (field.key === undefined || field.key === key) &&
            Object.keys(field).every((name) => ['type', 'key', 'label'].includes(name))
          );
        })
        ? undefined
        : 'field definitions';
    }
    default:
      return 'operation';
  }
}

// In the older chat cases the owner approved a weekly reminder. A schedule
// must never be upgraded to a job, a webhook or a second action by the model.
export function isWeeklyNotification(
  raw: string,
  workspaceId: string,
  weekday: 'mo' | 'fr',
): boolean {
  const args = parseWorkspaceCall(raw);
  if (args?.operation !== 'run_action' || args.query !== 'CreateAutomation') return false;
  return z
    .strictObject({
      path: z.strictObject({ workspaceId: z.literal(workspaceId).optional() }).optional(),
      params: z.strictObject({}).optional(),
      body: z.strictObject({
        name: z.string(),
        enabled: z.boolean(),
        scopeItemId: z.uuid().nullish(),
        trigger: z.object({
          type: z.literal('schedule'),
          freq: z.literal('weekly'),
          interval: z.literal(1).optional(),
          weekdays: z.tuple([z.literal(weekday)]),
        }),
        conditions: z.array(z.never()).nullish(),
        actions: z
          .array(
            z.strictObject({
              type: z.literal('notify'),
              title: z.string(),
              body: z.string().nullish(),
            }),
          )
          .length(1),
      }),
    })
    .safeParse(parseObject(args.specJson)).success;
}
