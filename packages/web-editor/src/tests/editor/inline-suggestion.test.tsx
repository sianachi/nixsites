import { act, renderHook, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import {
  InlineAiError,
  MAX_SELECTION_CHARS,
  streamInline,
  utf8Length,
} from '../../editor/inline-ai/inline-ai-stream';
import {
  MAX_TITLE_CHARS,
  checkTitle,
  numberTitles,
  parseNumberedTitles,
  suggestionFailure,
  useInlineSuggestion,
} from '../../editor/inline-ai/inline-suggestion';

vi.mock('@nix/web-platform/api/api-client-provider', () => ({ useApiClient: () => ({}) }));
vi.mock('../../editor/inline-ai/inline-ai-stream', async () => ({
  ...(await vi.importActual<Record<string, unknown>>('../../editor/inline-ai/inline-ai-stream')),
  streamInline: vi.fn(),
}));

const stream = vi.mocked(streamInline);

function deferred() {
  let resolve!: (text: string) => void;
  let reject!: (cause: unknown) => void;
  const promise = new Promise<{ text: string }>((ok, fail) => {
    resolve = (text) => {
      ok({ text });
    };
    reject = fail;
  });
  return { promise, resolve, reject };
}

describe('useInlineSuggestion', () => {
  beforeEach(() => {
    stream.mockReset();
  });

  it('runs one custom request and holds the text', async () => {
    stream.mockResolvedValue({ text: 'Trip plan' });
    const { result } = renderHook(() => useInlineSuggestion('w1', 'i1'));
    expect(result.current.state).toEqual({ phase: 'idle' });

    act(() => {
      result.current.run({ instruction: 'Name it', material: 'Flights and hotels' });
    });
    expect(result.current.state).toEqual({ phase: 'working' });
    await waitFor(() => {
      expect(result.current.state).toEqual({ phase: 'done', text: 'Trip plan' });
    });
    expect(stream.mock.calls[0]?.[1]).toMatchObject({
      workspaceId: 'w1',
      itemId: 'i1',
      kind: 'custom',
      instruction: 'Name it',
      selection: 'Flights and hotels',
    });
  });

  it('stops on cancel and never reports the cancelled answer', async () => {
    const first = deferred();
    stream.mockReturnValue(first.promise);
    const { result } = renderHook(() => useInlineSuggestion('w1', 'i1'));
    act(() => {
      result.current.run({ instruction: 'x', material: 'y' });
    });
    const signal = stream.mock.calls[0]?.[2].signal;

    act(() => {
      result.current.cancel();
    });
    expect(signal?.aborted).toBe(true);
    expect(result.current.state).toEqual({ phase: 'idle' });

    await act(async () => {
      first.resolve('Late title');
      await first.promise;
    });
    expect(result.current.state).toEqual({ phase: 'idle' });
  });

  it('ignores a replaced request that answers last', async () => {
    const first = deferred();
    const second = deferred();
    stream.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise);
    const { result } = renderHook(() => useInlineSuggestion('w1', 'i1'));
    act(() => {
      result.current.run({ instruction: 'x', material: 'one' });
    });
    act(() => {
      result.current.run({ instruction: 'x', material: 'two' });
    });
    await act(async () => {
      second.resolve('Second');
      await second.promise;
    });
    await act(async () => {
      first.resolve('First');
      await first.promise;
    });
    expect(result.current.state).toEqual({ phase: 'done', text: 'Second' });
  });

  it('says a failure in words', async () => {
    stream.mockRejectedValue(new InlineAiError('pets.inline_busy', 429));
    const { result } = renderHook(() => useInlineSuggestion('w1', 'i1'));
    act(() => {
      result.current.run({ instruction: 'x', material: 'y' });
    });
    await waitFor(() => {
      expect(result.current.state).toEqual({
        phase: 'failed',
        message: 'Too many writing requests are running at once. Try again in a moment.',
      });
    });
  });

  it('can be told about a failure found before asking', () => {
    const { result } = renderHook(() => useInlineSuggestion('w1', 'i1'));
    act(() => {
      result.current.fail('Nothing here yet.');
    });
    expect(result.current.state).toEqual({ phase: 'failed', message: 'Nothing here yet.' });
  });
});

describe('suggestionFailure', () => {
  it.each([
    ['pets.inline_disabled', 'Inline writing is switched off.'],
    ['pets.inline_item_locked', 'This note is locked, so its text is not sent to the assistant.'],
    [
      'pets.no_provider_key',
      'Add a Claude or OpenRouter key in Settings > AI to use the assistant.',
    ],
    ['pets.budget_exhausted', 'This month’s companion budget is spent.'],
    ['inline.offline', 'Nix could not be reached. Check your connection and try again.'],
    ['pets.not_found', 'This note could not be found, so nothing was sent.'],
  ])('maps %s', (code, words) => {
    expect(suggestionFailure(new InlineAiError(code))).toBe(words);
  });

  it('never leaves a failure blank', () => {
    expect(suggestionFailure(new Error('boom')).length).toBeGreaterThan(0);
    expect(suggestionFailure(new InlineAiError('something.new')).length).toBeGreaterThan(0);
  });
});

describe('checkTitle', () => {
  it('accepts one trimmed line and drops wrapping quotes', () => {
    expect(checkTitle('  Trip plan \n', 'Untitled')).toEqual({ kind: 'ok', title: 'Trip plan' });
    expect(checkTitle('“Trip plan”', 'Untitled')).toEqual({ kind: 'ok', title: 'Trip plan' });
  });

  it('refuses more than one line, markup, control characters, empty and over-long text', () => {
    for (const bad of [
      'Trip\nplan',
      '# Trip plan',
      '**Trip plan**',
      'See `code`',
      '- Trip plan',
      'a\u0007b',
      '   ',
      '',
      'x'.repeat(MAX_TITLE_CHARS + 1),
    ])
      expect(checkTitle(bad, 'Untitled')).toEqual({ kind: 'none' });
    expect(checkTitle('x'.repeat(MAX_TITLE_CHARS), 'Untitled').kind).toBe('ok');
  });

  it('says when the title is already that', () => {
    expect(checkTitle('Trip plan ', 'Trip plan')).toEqual({ kind: 'same' });
  });
});

describe('bulk titles', () => {
  it('numbers titles on one line each and stops at what fits', () => {
    expect(numberTitles(['A', 'B  \n c'])).toEqual({ text: '1. A\n2. B c', count: 2 });
    const long = Array.from({ length: 100 }, () => 'x'.repeat(400));
    const sent = numberTitles(long);
    expect(sent.count).toBeLessThan(100);
    expect(utf8Length(sent.text)).toBeLessThanOrEqual(MAX_SELECTION_CHARS);
    expect(sent.text.split('\n')).toHaveLength(sent.count);
  });

  it('reads the answer by number, ignoring stray lines, repeats and unchanged titles', () => {
    const current = ['teh plan', 'Fine', 'budgt', 'notes'];
    const answer = [
      'Here you go:',
      '1. The plan',
      '2) Fine',
      '3. Budget',
      '3. Budget again',
      '9. Nothing',
      'no number',
      '4. # heading',
    ].join('\n');
    expect([...parseNumberedTitles(answer, current)]).toEqual([
      [0, 'The plan'],
      [2, 'Budget'],
    ]);
  });
});
