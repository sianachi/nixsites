import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { StatusLine, UndoProvider } from '@nix/ui';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { InlineAiError, streamInline } from '@nix/web-editor/editor/inline-ai/inline-ai-stream';
import { onNotice, type Notice } from '@nix/web-foundation/lib/notices';
import { useInlineAiAvailable } from '@nix/web-editor/editor/inline-ai/use-inline-ai-available';
import { useTitleAi, type TitleAiSource } from '../../pages/editor/title-ai';
import { clearTitleOffer, useTitleOffers } from '../../pages/editor/title-suggestions';
import type { ShellContext } from '../../shell/shell-context';

const query = vi.hoisted(() => vi.fn());
vi.mock('@nix/web-platform/api/api-client-provider', () => ({
  useApiClient: () => ({ query }),
}));
vi.mock('@nix/web-editor/editor/inline-ai/use-inline-ai-available', () => ({
  useInlineAiAvailable: vi.fn(() => true),
}));
vi.mock('@nix/web-editor/editor/inline-ai/inline-ai-stream', async () => ({
  ...(await vi.importActual<Record<string, unknown>>(
    '@nix/web-editor/editor/inline-ai/inline-ai-stream',
  )),
  streamInline: vi.fn(),
}));

const stream = vi.mocked(streamInline);
const available = vi.mocked(useInlineAiAvailable);
const rename = vi.fn<(itemId: string, title: string) => Promise<{ refusal: string | null }>>(() =>
  Promise.resolve({ refusal: null }),
);
const tree = { rename } as unknown as ShellContext['tree'];

function Harness({
  title,
  source,
}: {
  readonly title: string;
  readonly source: TitleAiSource | undefined;
}) {
  const ai = useTitleAi({ source, tree, itemId: 'n1', title });
  return (
    <>
      <h1>{title}</h1>
      {ai.control}
      {ai.hint}
    </>
  );
}

const source: TitleAiSource = {
  workspaceId: 'w1',
  canSuggest: true,
  material: () => 'Flights, hotels',
};

function setup(title = 'Untitled note', given: TitleAiSource | null = source) {
  render(
    <UndoProvider>
      <Harness title={title} source={given ?? undefined} />
      <StatusLine />
    </UndoProvider>,
  );
}

async function choose(user: ReturnType<typeof userEvent.setup>, name: string) {
  await user.click(screen.getByRole('button', { name: 'AI title suggestions' }));
  await user.click(await screen.findByRole('menuitem', { name }));
}

describe('title suggestions beside the title', () => {
  // What the shell's status line would say.
  const notices: Notice[] = [];
  let stop: () => void;

  beforeEach(() => {
    notices.length = 0;
    stop = onNotice((notice) => notices.push(notice));
    stream.mockReset();
    query.mockReset();
    rename.mockReset();
    rename.mockResolvedValue({ refusal: null });
    available.mockReturnValue(true);
    vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(true);
    clearTitleOffer('n1');
  });
  afterEach(() => {
    stop();
    vi.restoreAllMocks();
  });

  it('offers only a suggestion for a placeholder title, and both for a real one', async () => {
    const user = userEvent.setup();
    setup('Untitled note');
    await user.click(screen.getByRole('button', { name: 'AI title suggestions' }));
    expect(screen.getAllByRole('menuitem').map((item) => item.textContent)).toEqual([
      'Suggest a title',
    ]);
  });

  it('offers both entries for a titled item and cleans up from the title alone', async () => {
    const user = userEvent.setup();
    stream.mockResolvedValue({ text: 'Trip plan' });
    setup('trip  plan');
    await user.click(screen.getByRole('button', { name: 'AI title suggestions' }));
    expect(screen.getAllByRole('menuitem').map((item) => item.textContent)).toEqual([
      'Suggest a title',
      'Clean up title',
    ]);
    await user.click(screen.getByRole('menuitem', { name: 'Clean up title' }));
    expect(stream.mock.calls[0]?.[1]).toMatchObject({ kind: 'custom', selection: 'trip  plan' });
    expect(await screen.findByText(/Suggested title: Trip plan/)).toBeInTheDocument();
  });

  it('withholds Suggest when there is nothing to read', async () => {
    const user = userEvent.setup();
    setup('Plan', { ...source, canSuggest: false });
    await user.click(screen.getByRole('button', { name: 'AI title suggestions' }));
    expect(screen.getAllByRole('menuitem').map((item) => item.textContent)).toEqual([
      'Clean up title',
    ]);
  });

  it('is absent for an item that cannot be renamed', () => {
    setup('Plan', null);
    expect(screen.queryByRole('button', { name: 'AI title suggestions' })).toBeNull();
  });

  it('is absent offline', () => {
    vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
    setup();
    expect(screen.queryByRole('button', { name: 'AI title suggestions' })).toBeNull();
  });

  it('is absent when inline AI is off', () => {
    available.mockReturnValue(false);
    setup();
    expect(screen.queryByRole('button', { name: 'AI title suggestions' })).toBeNull();
  });

  it('shows the thinking line with a way to cancel', async () => {
    const user = userEvent.setup();
    stream.mockReturnValue(new Promise(() => undefined));
    setup();
    await choose(user, 'Suggest a title');
    expect(screen.getByText('Thinking of a title…')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(screen.queryByText('Thinking of a title…')).toBeNull();
    expect(rename).not.toHaveBeenCalled();
  });

  it('renames only when Use is pressed, and Undo puts the old title back', async () => {
    const user = userEvent.setup();
    stream.mockResolvedValue({ text: 'Trip plan' });
    setup();
    await choose(user, 'Suggest a title');
    expect(rename).not.toHaveBeenCalled();

    await user.click(await screen.findByRole('button', { name: /^Use / }));
    expect(rename).toHaveBeenCalledWith('n1', 'Trip plan');
    rename.mockResolvedValueOnce({ refusal: 'Rename refused' });
    await user.click(await screen.findByRole('button', { name: /undo/i }));
    expect(screen.getByRole('status')).toHaveTextContent('Rename refused');
    await user.click(screen.getByRole('button', { name: 'Retry Undo' }));
    expect(rename).toHaveBeenCalledTimes(3);
    expect(rename).toHaveBeenLastCalledWith('n1', 'Untitled note');
  });

  it('says when the answer is unusable or already the title', async () => {
    const user = userEvent.setup();
    stream.mockResolvedValue({ text: '# Heading\nmore' });
    setup('Plan');
    await choose(user, 'Suggest a title');
    expect(await screen.findByText('No title came back this time.')).toBeInTheDocument();

    stream.mockResolvedValue({ text: 'Plan' });
    await user.click(screen.getByRole('button', { name: 'Dismiss' }));
    await choose(user, 'Clean up title');
    expect(await screen.findByText('The title already looks fine.')).toBeInTheDocument();
  });

  it('says a failure in words in the same place', async () => {
    const user = userEvent.setup();
    stream.mockRejectedValue(new InlineAiError('pets.budget_exhausted', 402));
    setup();
    await choose(user, 'Suggest a title');
    expect(await screen.findByText('This month’s companion budget is spent.')).toBeInTheDocument();
  });

  it('says so when there is nothing to read yet', async () => {
    const user = userEvent.setup();
    setup('Untitled note', { ...source, material: () => '  ' });
    await choose(user, 'Suggest a title');
    expect(stream).not.toHaveBeenCalled();
    expect(await screen.findByText(/nothing here to suggest a title from/)).toBeInTheDocument();
  });

  it('says a refused rename in words, records no undo and keeps the suggestion', async () => {
    const user = userEvent.setup();
    stream.mockResolvedValue({ text: 'Trip plan' });
    rename.mockResolvedValue({ refusal: 'You can read this item but not change it.' });
    setup();
    await choose(user, 'Suggest a title');
    await user.click(await screen.findByRole('button', { name: /^Use / }));

    await waitFor(() => {
      expect(notices.map((notice) => notice.message)).toEqual([
        'The title was not changed. You can read this item but not change it.',
      ]);
    });
    expect(screen.queryByText(/^Renamed/)).toBeNull();
    expect(screen.queryByRole('button', { name: /undo/i })).toBeNull();
    // Still a suggestion: not accepted, and Use is there to try again.
    expect(screen.getByText(/Suggested title: Trip plan/)).toBeInTheDocument();
  });

  it('shows a kept automatic offer only under the placeholder it was asked about', () => {
    useTitleOffers.setState({ offers: { n1: { title: 'Trip plan', asked: 'Untitled note' } } });
    const view = (title: string) => (
      <UndoProvider>
        <Harness title={title} source={source} />
        <StatusLine />
      </UndoProvider>
    );
    const { rerender } = render(view('Untitled note'));
    expect(screen.getByText(/Suggested title: Trip plan/)).toBeInTheDocument();
    // Renamed by hand to something that still starts with the placeholder word.
    rerender(view('Untitled thoughts on Lisbon'));
    expect(screen.queryByText(/Suggested title: Trip plan/)).toBeNull();
  });

  it('uses the automatic offer when Core still has the placeholder title', async () => {
    const user = userEvent.setup();
    useTitleOffers.setState({ offers: { n1: { title: 'Trip plan', asked: 'Untitled note' } } });
    query.mockResolvedValue({ title: 'Untitled note' });
    setup('Untitled note');
    await user.click(screen.getByRole('button', { name: /^Use / }));
    await waitFor(() => {
      expect(rename).toHaveBeenCalledWith('n1', 'Trip plan');
    });
    expect(useTitleOffers.getState().offers.n1).toBeUndefined();
  });

  it('does not rename when the item was renamed elsewhere since the offer, and says why', async () => {
    const user = userEvent.setup();
    useTitleOffers.setState({ offers: { n1: { title: 'Trip plan', asked: 'Untitled note' } } });
    // This page still shows the placeholder; another device has named the item.
    query.mockResolvedValue({ title: 'Lisbon in May' });
    setup('Untitled note');
    await user.click(screen.getByRole('button', { name: /^Use / }));

    await waitFor(() => {
      expect(notices.map((notice) => notice.message)).toEqual([
        'The title was not changed: this item has been renamed to “Lisbon in May” since “Trip plan” was suggested.',
      ]);
    });
    expect(rename).not.toHaveBeenCalled();
    expect(useTitleOffers.getState().offers.n1).toBeUndefined();
  });

  it('does not rename when the title cannot be checked first', async () => {
    const user = userEvent.setup();
    useTitleOffers.setState({ offers: { n1: { title: 'Trip plan', asked: 'Untitled note' } } });
    query.mockRejectedValue(new Error('offline'));
    setup('Untitled note');
    await user.click(screen.getByRole('button', { name: /^Use / }));
    await waitFor(() => {
      expect(notices[0]?.message).toMatch(/could not be checked first/);
    });
    expect(rename).not.toHaveBeenCalled();
  });
});
