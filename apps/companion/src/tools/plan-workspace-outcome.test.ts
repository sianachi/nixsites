import { describe, expect, it } from 'vitest';
import { workspacePlanOutcome } from './plan-workspace-outcome.ts';

describe('bounded workspace execution outcomes', () => {
  it.each([
    ['build_blueprint', '{"complete":true,"ledger":[{"status":"done"}]}', 'completed'],
    [
      'build_blueprint',
      '{"complete":false,"ledger":[{"status":"done"},{"status":"failed"}]}',
      'partial',
    ],
    ['create_note', '{"created":true,"contentConfirmed":false,"id":"created-note"}', 'unknown'],
    ['create_entries', '{"operation":"create_entries","complete":true}', 'completed'],
    ['create_entries', '{"complete":false,"created":[{"index":0}],"uncertainIndex":1}', 'partial'],
    ['create_entries', '{"complete":false,"unconfirmedBodyIndex":0}', 'partial'],
    ['create_entries', '{"outcome":"uncertain"}', 'unknown'],
    ['update_view', '{"outcome":"uncertain"}', 'unknown'],
    ['run_action', '{"outcome":"uncertain"}', 'unknown'],
    ['rename_item', '{"id":"renamed","title":"New title"}', 'completed'],
    ['build_blueprint', '{"truncated":true,"preview":"partial ledger"}', 'unknown'],
    ['list_items', '{"truncated":true,"items":[]}', 'completed'],
  ])('classifies %s using its observed receipt', (operation, text, expected) => {
    expect(workspacePlanOutcome(operation, text)).toBe(expected);
  });
});
