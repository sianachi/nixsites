import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { InlineAiError, streamInline } from '@nix/web-editor/editor/inline-ai/inline-ai-stream';
import { useInlineAiAvailable } from '@nix/web-editor/editor/inline-ai/use-inline-ai-available';
import { onNotice, type Notice } from '@nix/web-foundation/lib/notices';
import { useTitleSuggestionPreference } from '@nix/web-foundation/lib/suggestion-preferences';
import type { TitleAiSource } from '../../pages/editor/title-ai';
import { clearTitleOffer, useTitleOffers } from '../../pages/editor/title-suggestions';
import { useTitleOnLeave } from '../../pages/editor/use-title-on-leave';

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
const rename = vi.fn<(itemId: string, title: string) => Promise<{ refusal: string | null }>>(() =>
  Promise.resolve({ refusal: null }),
);
const source: TitleAiSource = { workspaceId: 'w1', canSuggest: true, material: () => '' };
const LONG = Array.from({ length: 40 }, (_, index) => `word${String(index)}`).join(' ');
const kids = (count: number) =>
  Array.from({ length: count }, (_, i) => ({ title: `Kid ${String(i)}` }));

function Harness({
  title = 'Untitled note',
  text = LONG,
  children = [],
  given = source,
}: {
  readonly title?: string;
  readonly text?: string | null;
  readonly children?: readonly {
    readonly title: string;
    readonly settings?: { readonly withholdFromPets?: boolean };
  }[];
  readonly given?: TitleAiSource | null;
}) {
  const body = text === null ? null : { text: () => text, editable: true, synced: true };
  const leave = useTitleOnLeave({
    itemId: 'n1',
    title,
    source: given ?? undefined,
    body,
    children,
    properties: undefined,
    rename,
  });
  return (
    <>
      <div onBlur={leave.onBlur}>
        <button type="button">inside</button>
      </div>
      <button type="button">outside</button>
    </>
  );
}

async function leaveByBlur(user: ReturnType<typeof userEvent.setup>) {
  await user.click(screen.getByRole('button', { name: 'inside' }));
  await user.click(screen.getByRole('button', { name: 'outside' }));
}

describe('automatic title suggestion on leaving an untitled item', () => {
  const notices: Notice[] = [];
  let stop: () => void;

  beforeEach(() => {
    stream.mockReset();
    stream.mockResolvedValue({ text: 'Trip plan' });
    rename.mockReset();
    rename.mockResolvedValue({ refusal: null });
    query.mockReset();
    query.mockResolvedValue({ title: 'Untitled note' });
    notices.length = 0;
    stop = onNotice((notice) => notices.push(notice));
    localStorage.clear();
    clearTitleOffer('n1');
    vi.mocked(useInlineAiAvailable).mockReturnValue(true);
    useTitleSuggestionPreference.setState({ setting: 'on', saved: true });
    vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(true);
  });
  afterEach(async () => {
    stop();
    vi.restoreAllMocks();
    // Let an unfinished request clear the one-in-flight latch before the next test.
    await waitFor(() => {
      expect(true).toBe(true);
    });
  });

  it('asks once when focus leaves a long untitled note and keeps the answer for the title', async () => {
    const user = userEvent.setup();
    render(<Harness />);
    await leaveByBlur(user);
    await waitFor(() => {
      expect(useTitleOffers.getState().offers.n1?.title).toBe('Trip plan');
    });
    expect(stream).toHaveBeenCalledTimes(1);
    expect(rename).not.toHaveBeenCalled();
    // Still on the item: the hint under the title carries it, not a notice.
    expect(notices).toEqual([]);
  });

  it('asks for a collection with three children, on navigating away, and tells by notice', async () => {
    const { unmount } = render(<Harness text={null} children={kids(3)} />);
    unmount();
    await waitFor(() => {
      expect(notices).toHaveLength(1);
    });
    expect(notices[0]?.message).toBe('Name “Untitled note” as “Trip plan”?');
    expect(notices[0]?.action?.label).toBe('Use');
    expect(rename).not.toHaveBeenCalled();
    expect(useTitleOffers.getState().offers.n1?.title).toBe('Trip plan');
  });

  it('never asks twice for the same item', async () => {
    const user = userEvent.setup();
    const first = render(<Harness />);
    await leaveByBlur(user);
    await waitFor(() => {
      expect(useTitleOffers.getState().offers.n1?.title).toBe('Trip plan');
    });
    first.unmount();
    clearTitleOffer('n1');
    render(<Harness />).unmount();
    await Promise.resolve();
    expect(stream).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['a titled item', { title: 'Plan' }],
    ['a short note', { text: 'Just a few words.' }],
    ['a collection with two children', { text: null, children: kids(2) }],
    ['an item that cannot be renamed', { given: null }],
  ])('does not ask for %s', async (_name, props) => {
    const user = userEvent.setup();
    render(<Harness {...props} />);
    await leaveByBlur(user);
    expect(stream).not.toHaveBeenCalled();
  });

  it('does not ask offline, with inline AI off, or with the setting off', async () => {
    const user = userEvent.setup();
    vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
    const offline = render(<Harness />);
    await leaveByBlur(user);
    offline.unmount();
    vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(true);

    vi.mocked(useInlineAiAvailable).mockReturnValue(false);
    const off = render(<Harness />);
    await leaveByBlur(user);
    off.unmount();
    vi.mocked(useInlineAiAvailable).mockReturnValue(true);

    useTitleSuggestionPreference.setState({ setting: 'off' });
    render(<Harness />);
    await leaveByBlur(user);

    expect(stream).not.toHaveBeenCalled();
  });

  it('does not count moving within the item, or into the title field, as leaving', async () => {
    const user = userEvent.setup();
    render(
      <>
        <Harness />
        <input aria-label="title" />
      </>,
    );
    await user.click(screen.getByRole('button', { name: 'inside' }));
    await user.click(screen.getByRole('textbox', { name: 'title' }));
    expect(stream).not.toHaveBeenCalled();
  });

  it('stays silent when Core refuses', async () => {
    const user = userEvent.setup();
    stream.mockRejectedValue(new InlineAiError('pets.budget_exhausted', 402));
    render(<Harness />);
    await leaveByBlur(user);
    await waitFor(() => {
      expect(stream).toHaveBeenCalledTimes(1);
    });
    await Promise.resolve();
    expect(notices).toEqual([]);
    expect(useTitleOffers.getState().offers.n1).toBeUndefined();
  });

  it('drops an unusable answer without a word', async () => {
    const user = userEvent.setup();
    stream.mockResolvedValue({ text: '# not a title\nat all' });
    render(<Harness />);
    await leaveByBlur(user);
    await waitFor(() => {
      expect(stream).toHaveBeenCalledTimes(1);
    });
    await Promise.resolve();
    expect(notices).toEqual([]);
    expect(useTitleOffers.getState().offers.n1).toBeUndefined();
  });

  it('asks once more after a refusal, but not after an answer that was unusable', async () => {
    const user = userEvent.setup();
    stream.mockRejectedValueOnce(new InlineAiError('pets.budget_exhausted', 402));
    stream.mockResolvedValueOnce({ text: '# not a title\nat all' });
    render(<Harness />);
    await leaveByBlur(user);
    await waitFor(() => {
      expect(stream).toHaveBeenCalledTimes(1);
    });
    await leaveByBlur(user);
    await waitFor(() => {
      expect(stream).toHaveBeenCalledTimes(2);
    });
    // The second request was answered and paid for: a third leave does not spend again.
    await leaveByBlur(user);
    await leaveByBlur(user);
    expect(stream).toHaveBeenCalledTimes(2);
  });

  it('the notice Use renames once through the shared rename', async () => {
    const { unmount } = render(<Harness text={null} children={kids(3)} />);
    unmount();
    await waitFor(() => {
      expect(notices).toHaveLength(1);
    });
    notices[0]?.action?.onAction();
    await waitFor(() => {
      expect(rename).toHaveBeenCalledWith('n1', 'Trip plan');
    });
    notices[0]?.action?.onAction();
    await Promise.resolve();
    expect(rename).toHaveBeenCalledTimes(1);
  });

  it('the notice Use leaves a title typed since alone and explains itself', async () => {
    const { unmount } = render(<Harness text={null} children={kids(3)} />);
    unmount();
    await waitFor(() => {
      expect(notices).toHaveLength(1);
    });
    // Renamed by hand, here or on another device, before Use is pressed.
    query.mockResolvedValue({ title: 'Lisbon in May' });
    notices[0]?.action?.onAction();
    await waitFor(() => {
      expect(notices).toHaveLength(2);
    });
    expect(notices[1]?.message).toBe(
      'The title was not changed: this item has been renamed to “Lisbon in May” since “Trip plan” was suggested.',
    );
    expect(notices[1]?.action).toBeUndefined();
    expect(rename).not.toHaveBeenCalled();
  });

  it('the notice Use says a refused rename in words', async () => {
    rename.mockResolvedValue({ refusal: 'This item is read-only.' });
    const { unmount } = render(<Harness text={null} children={kids(3)} />);
    unmount();
    await waitFor(() => {
      expect(notices).toHaveLength(1);
    });
    notices[0]?.action?.onAction();
    await waitFor(() => {
      expect(notices).toHaveLength(2);
    });
    expect(notices[1]?.message).toBe('The title was not changed. This item is read-only.');
    // Not accepted: the offer is still there.
    expect(useTitleOffers.getState().offers.n1?.title).toBe('Trip plan');
  });

  it('never sends the title of a child withheld from companions', async () => {
    const { unmount } = render(
      <Harness
        text={null}
        children={[...kids(3), { title: 'Private diary', settings: { withholdFromPets: true } }]}
      />,
    );
    unmount();
    await waitFor(() => {
      expect(stream).toHaveBeenCalledTimes(1);
    });
    const sent = (stream.mock.calls[0]?.[1] as { selection: string }).selection;
    expect(sent).toContain('Kid 0');
    expect(sent).not.toContain('Private diary');
  });
});
