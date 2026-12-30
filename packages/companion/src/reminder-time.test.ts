import { describe, expect, it } from 'vitest';
import { flattenToolCall } from './tool-wire.js';
import { workspaceToolSchema } from './tool-args.js';

const itemId = '11111111-1111-4111-8111-111111111111';
const stage = (reminder: unknown) =>
  flattenToolCall('nix_set_properties', { itemId, properties: { reminder, owner: 'Ayo' } });
describe('one-time reminder review', () => {
  it.each([
    ['2027-06-01T09:00[Europe/London]', '2027-06-01T09:00:00+01:00[Europe/London]'],
    ['2027-01-01T09:00[Europe/London]', '2027-01-01T09:00:00+00:00[Europe/London]'],
    ['2026-10-25T01:30+00:00[Europe/London]', '2026-10-25T01:30:00+00:00[Europe/London]'],
    ['2026-10-25T01:30+01:00[Europe/London]', '2026-10-25T01:30:00+01:00[Europe/London]'],
    ['2027-12-31T00:05[Asia/Kolkata]', '2027-12-31T00:05:00+05:30[Asia/Kolkata]'],
    [null, null],
  ])('fixes the intended instant before approval for %s', (input, expected) => {
    const args = workspaceToolSchema.parse(JSON.parse(stage(input).flat ?? 'null'));
    expect(JSON.parse(args.propertiesJson)).toEqual({ reminder: expected, owner: 'Ayo' });
  });
  it.each([
    '2027-06-01T09:00',
    '2027-06-01T09:00+01:00',
    '2027-06-01T08:00Z',
    0,
    false,
    { when: '2027-06-01T09:00[Europe/London]' },
    '2027-03-28T01:30[Europe/London]',
    '2026-10-25T01:30[Europe/London]',
    '2027-02-30T13:00[Europe/London]',
    '2027-04-03T12:00+00:00[Europe/London]',
    '2027-12-12T12:00[Bad/Zone]',
  ])('refuses an ambiguous or impossible time without storing another field (%s)', (input) => {
    const result = stage(input);
    expect(result.flat).toBeUndefined();
    expect(result.reason).toContain('Check the reminder');
  });
});
