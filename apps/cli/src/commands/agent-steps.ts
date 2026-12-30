import type { ChatCase, WORKSPACE_OPERATIONS } from '@nix/structure-spec';

// The provider sees only the user prompt. Reference calls exercise the same task
// without a model and never participate in grading the provider's reply.
export type Fields = Record<string, unknown>;
export interface Step {
  operation: (typeof WORKSPACE_OPERATIONS)[number];
  args: Fields;
  refusal?: string;
}
export interface Scenario {
  test: ChatCase;
  steps: Step[];
}

export const step = (operation: Step['operation'], args: Fields): Step => ({ operation, args });
export const structure = (item = 'queue'): Step => step('read_structure', { itemId: '@' + item });
export const readView = (name: string, item = 'queue'): Step =>
  step('read_view', { itemId: '@' + item, query: { viewId: '#' + name } });
export const readItem = (item: string): Step => step('read_item', { itemId: '@' + item });
export const change = (
  item: string,
  properties: Fields,
  view?: string,
  container = 'queue',
): Step =>
  step('set_properties', {
    itemId: '@' + item,
    properties,
    ...(view ? { view: { containerId: '@' + container, viewId: '#' + view } } : {}),
  });
export const value = (item: string, key: string, equals: unknown): Fields => ({
  kind: 'value',
  item,
  key,
  equals,
});
export const saved = (name: string, equals: Fields = {}, item = 'queue'): Fields => ({
  kind: 'view',
  item,
  name,
  equals,
});
export const views = ['Today', 'Backlog', 'Flow', 'Dates', 'Estimates'];
export type AddScenario = (
  id: string,
  prompt: string,
  steps: Step[],
  asserts: Fields[],
  options?: Fields,
) => void;
