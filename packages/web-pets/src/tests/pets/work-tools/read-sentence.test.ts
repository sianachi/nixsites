import type { PetToolCall } from '@nix/api-client';
import { describe, expect, it } from 'vitest';
import { approvalLabels } from '../../../pets/approval/approval-labels';
import { describeReadSentence, workingSentence } from '../../../pets/work-tools/read-sentence';

const search = {
  operation: 'search',
  query: 'alpha',
  title: '',
  markdown: '',
  itemId: '',
  parentId: '',
  propertiesJson: '',
};
const call = (
  args: object,
  result = '',
  status: PetToolCall['status'] = 'completed',
): PetToolCall => ({
  id: 't',
  arguments: JSON.stringify(args),
  status,
  result,
  claimId: '',
});

describe('read sentences', () => {
  it('shows the query or address of a web read, so the owner sees what leaves', () => {
    const page = { ...search, operation: 'web_read', query: 'https://example.com/jobs' };
    const found = { ...search, operation: 'web_search', query: 'ebike deals' };
    expect(describeReadSentence(call(page), page as never, true)).toBe(
      'Read the page https://example.com/jobs',
    );
    expect(describeReadSentence(call(found), found as never, true)).toBe(
      'Searched the web for "ebike deals"',
    );
  });

  it('counts the rows of a finished search', () => {
    const tool = call(search, JSON.stringify({ items: [1, 2, 3, 4, 5, 6] }));
    expect(describeReadSentence(tool, search as never, true)).toBe(
      'Searched for "alpha", 6 results',
    );
  });
  it('says what a running read is doing, in plain words', () => {
    expect(workingSentence(call(search, '', 'claimed'))).toBe('Searching for "alpha"…');
    expect(workingSentence(undefined)).toBe('Thinking…');
  });

  it('names the canvas tools in plain words', () => {
    const read = { ...search, operation: 'read_canvas', query: '' };
    expect(describeReadSentence(call(read), read as never, true)).toBe('Read a canvas');
    expect(approvalLabels.edit_canvas).toBe('Draw on canvas');
    expect(approvalLabels.read_canvas).toBe('Read canvas');
  });
});
