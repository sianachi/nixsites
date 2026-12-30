import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { StatusLine, UndoProvider } from '@nix/ui';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { ContainerData } from '@nix/web-collections/core/use-container';
import { streamInline } from '@nix/web-editor/editor/inline-ai/inline-ai-stream';
import { useInlineAiAvailable } from '@nix/web-editor/editor/inline-ai/use-inline-ai-available';
import { onNotice, type Notice } from '@nix/web-foundation/lib/notices';
import { CleanUpTitles } from '../../../core/clean-up-titles';

const execute = vi.fn();
const reloadTree = vi.fn(() => Promise.resolve());
const reloadContainer = vi.fn(() => Promise.resolve());

vi.mock('@nix/web-platform/api/api-client-provider', () => ({
  useApiClient: () => ({ execute }),
  useOptionalApiClient: () => ({ execute }),
}));
vi.mock('@nix/web-workspaces/workspaces/workspace-context', () => ({
  useOptionalWorkspace: () => ({ workspaceId: 'w1' }),
}));
vi.mock('@nix/web-collections/items/item-commands-context', () => ({
  useOptionalItemCommands: () => ({ tree: { reload: reloadTree } }),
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

function row(id: string, title: string, extra: Record<string, unknown> = {}) {
  return { id, title, type: 'note', managedBy: null, ...extra };
}

function container(children: ReturnType<typeof row>[]): ContainerData {
  return {
    itemId: 'c1',
    status: 'ready',
    locked: false,
    children,
    reload: reloadContainer,
  } as unknown as ContainerData;
}

function setup(
  children: ReturnType<typeof row>[],
  { shown = children.map((child) => child.id), selected = [] as string[] } = {},
) {
  render(
    <UndoProvider>
      <CleanUpTitles container={container(children)} shown={shown} selected={new Set(selected)} />
      <StatusLine />
    </UndoProvider>,
  );
}

function sentRows(): { itemId: string; title: string }[] {
  return (execute.mock.calls.at(-1)?.[0] as { body: { rows: { itemId: string; title: string }[] } })
    .body.rows;
}

describe('Clean up titles', () => {
  const notices: Notice[] = [];
  let stop: () => void;

  beforeEach(() => {
    stream.mockReset();
    execute.mockReset();
    reloadTree.mockClear();
    reloadContainer.mockClear();
    notices.length = 0;
    stop = onNotice((notice) => notices.push(notice));
    vi.mocked(useInlineAiAvailable).mockReturnValue(true);
    vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(true);
  });
  afterEach(() => {
    stop();
    vi.restoreAllMocks();
  });

  it('proposes renames by number, then renames the ticked ones in one batch with one undo', async () => {
    const user = userEvent.setup();
    stream.mockResolvedValue({
      text: 'Here:\n1. The plan\n2. Fine\nnonsense\n3. Budget\n7. Ghost',
    });
    execute.mockResolvedValue({
      rows: [
        { index: 0, status: 'updated' },
        { index: 1, status: 'updated' },
      ],
    });
    setup([row('a', 'teh plan'), row('b', 'Fine'), row('c', 'budgt')]);

    await user.click(screen.getByRole('button', { name: 'Clean up titles' }));
    expect(stream.mock.calls[0]?.[1]).toMatchObject({
      itemId: 'c1',
      kind: 'custom',
      selection: '1. teh plan\n2. Fine\n3. budgt',
    });
    const dialog = await screen.findByRole('dialog', { name: 'Clean up titles' });
    const boxes = within(dialog).getAllByRole('checkbox');
    expect(
      boxes.map((box) => box.getAttribute('aria-label') ?? box.closest('label')?.textContent),
    ).toEqual(['teh plan → The plan', 'budgt → Budget']);
    expect(boxes.every((box) => (box as HTMLInputElement).checked)).toBe(true);
    expect(execute).not.toHaveBeenCalled();

    await user.click(within(dialog).getByRole('button', { name: 'Rename 2 items' }));
    await waitFor(() => {
      expect(execute).toHaveBeenCalledTimes(1);
    });
    expect(sentRows()).toEqual([
      expect.objectContaining({ itemId: 'a', title: 'The plan', parentId: 'c1' }),
      expect.objectContaining({ itemId: 'c', title: 'Budget', parentId: 'c1' }),
    ]);
    expect(reloadTree).toHaveBeenCalled();

    await user.click(await screen.findByRole('button', { name: /undo/i }));
    await waitFor(() => {
      expect(execute).toHaveBeenCalledTimes(2);
    });
    expect(sentRows().map((entry) => [entry.itemId, entry.title])).toEqual([
      ['a', 'teh plan'],
      ['c', 'budgt'],
    ]);
  });

  it('renames only what stays ticked', async () => {
    const user = userEvent.setup();
    stream.mockResolvedValue({ text: '1. A one\n2. B two' });
    execute.mockResolvedValue({ rows: [{ index: 0, status: 'updated' }] });
    setup([row('a', 'a one'), row('b', 'b two')]);
    await user.click(screen.getByRole('button', { name: 'Clean up titles' }));
    const dialog = await screen.findByRole('dialog');
    await user.click(within(dialog).getByRole('checkbox', { name: /b two/ }));
    await user.click(within(dialog).getByRole('button', { name: 'Rename 1 item' }));
    await waitFor(() => {
      expect(execute).toHaveBeenCalled();
    });
    expect(sentRows().map((entry) => entry.itemId)).toEqual(['a']);
  });

  it('acts on the selection when there is one, and on the shown rows otherwise', async () => {
    const user = userEvent.setup();
    stream.mockResolvedValue({ text: '1. Same' });
    setup([row('a', 'Same'), row('b', 'Other')], { shown: ['a', 'b'], selected: ['a'] });
    await user.click(screen.getByRole('button', { name: 'Clean up titles' }));
    await waitFor(() => {
      expect(stream).toHaveBeenCalled();
    });
    expect(stream.mock.calls[0]?.[1].selection).toBe('1. Same');
  });

  it('says the titles already look fine when nothing changes', async () => {
    const user = userEvent.setup();
    stream.mockResolvedValue({ text: '1. Plan\n2. Budget' });
    setup([row('a', 'Plan'), row('b', 'Budget')]);
    await user.click(screen.getByRole('button', { name: 'Clean up titles' }));
    await waitFor(() => {
      expect(notices[0]?.message).toBe('The titles already look fine.');
    });
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('stops at 100 rows and says so, and counts rows that cannot be renamed', async () => {
    const user = userEvent.setup();
    const rows = Array.from({ length: 120 }, (_, index) =>
      row(`r${String(index)}`, `t${String(index)}`),
    );
    rows.push(row('m', 'msg', { type: 'message' }));
    stream.mockResolvedValue({ text: '1. T0' });
    setup(rows);
    await user.click(screen.getByRole('button', { name: 'Clean up titles' }));
    const dialog = await screen.findByRole('dialog');
    expect(stream.mock.calls[0]?.[1].selection.split('\n')).toHaveLength(100);
    expect(dialog).toHaveTextContent('Checked the first 100 of 120 titles.');
    expect(dialog).toHaveTextContent(
      '1 item was skipped: it cannot be renamed here or is withheld from companions.',
    );
  });

  it('keeps within what the endpoint takes and says how many were checked', async () => {
    const user = userEvent.setup();
    const rows = Array.from({ length: 100 }, (_, index) =>
      row(`r${String(index)}`, `${'x'.repeat(400)}${String(index)}`),
    );
    stream.mockResolvedValue({ text: '1. Changed' });
    setup(rows);
    await user.click(screen.getByRole('button', { name: 'Clean up titles' }));
    const dialog = await screen.findByRole('dialog');
    expect(dialog).toHaveTextContent(/Checked the first \d+ of 100 titles\./);
  });

  it('reports rows Core refused in words, and undoes only what was renamed', async () => {
    const user = userEvent.setup();
    stream.mockResolvedValue({ text: '1. A one\n2. B two' });
    execute.mockResolvedValue({
      rows: [
        { index: 0, status: 'updated' },
        { index: 1, status: 'error', error: { code: 'items.locked', message: 'It is locked.' } },
      ],
    });
    setup([row('a', 'a one'), row('b', 'b two')]);
    await user.click(screen.getByRole('button', { name: 'Clean up titles' }));
    await user.click(await screen.findByRole('button', { name: 'Rename 2 items' }));
    await waitFor(() => {
      expect(notices.at(-1)?.message).toBe('1 title was not renamed: It is locked.');
    });
    await user.click(await screen.findByRole('button', { name: /undo/i }));
    await waitFor(() => {
      expect(execute).toHaveBeenCalledTimes(2);
    });
    expect(sentRows().map((entry) => entry.itemId)).toEqual(['a']);
  });

  it('never sends the title of an item withheld from companions', async () => {
    const user = userEvent.setup();
    stream.mockResolvedValue({ text: '1. Plan' });
    setup([row('a', 'plan'), row('b', 'privat diary', { settings: { withholdFromPets: true } })]);
    await user.click(screen.getByRole('button', { name: 'Clean up titles' }));
    await screen.findByRole('dialog');
    expect(stream.mock.calls[0]?.[1]).toMatchObject({ selection: '1. plan' });
    expect(screen.getByRole('dialog')).toHaveTextContent('1 item was skipped');
  });

  it('offers nothing for a container under a closed lock, even for a selected child', () => {
    // Core refuses the listing (423 items.locked) so the children never arrive; the flag is the guard.
    render(
      <UndoProvider>
        <CleanUpTitles
          container={{ ...container([row('a', 'secret plan')]), locked: true }}
          shown={['a']}
          selected={new Set(['a'])}
        />
      </UndoProvider>,
    );
    expect(screen.queryByRole('button', { name: 'Clean up titles' })).toBeNull();
    expect(stream).not.toHaveBeenCalled();
  });

  it('leaves alone a title that changed while the review was open, and says so', async () => {
    const user = userEvent.setup();
    stream.mockResolvedValue({ text: '1. The plan\n2. Budget' });
    execute.mockResolvedValue({ rows: [{ index: 0, status: 'updated' }] });
    const view = (children: ReturnType<typeof row>[]) => (
      <UndoProvider>
        <CleanUpTitles container={container(children)} shown={['a', 'b']} selected={new Set()} />
        <StatusLine />
      </UndoProvider>
    );
    const { rerender } = render(view([row('a', 'teh plan'), row('b', 'budgt')]));
    await user.click(screen.getByRole('button', { name: 'Clean up titles' }));
    await screen.findByRole('dialog');
    // Somebody renames the second row by hand before Rename is pressed.
    rerender(view([row('a', 'teh plan'), row('b', 'Budget 2027')]));
    await user.click(screen.getByRole('button', { name: 'Rename 2 items' }));
    await waitFor(() => {
      expect(execute).toHaveBeenCalledTimes(1);
    });
    expect(sentRows()).toEqual([{ parentId: 'c1', itemId: 'a', title: 'The plan' }]);
    await waitFor(() => {
      expect(notices.at(-1)?.message).toBe(
        '1 title was left alone because it changed while you were reviewing.',
      );
    });
  });

  it('says a failed request in words', async () => {
    const user = userEvent.setup();
    stream.mockRejectedValue(new Error('boom'));
    setup([row('a', 'Plan')]);
    await user.click(screen.getByRole('button', { name: 'Clean up titles' }));
    await waitFor(() => {
      expect(notices[0]?.message.length).toBeGreaterThan(0);
    });
  });

  it('is absent when inline AI is off, offline, or there are no rows', () => {
    vi.mocked(useInlineAiAvailable).mockReturnValue(false);
    const { unmount } = render(
      <CleanUpTitles container={container([row('a', 'A')])} shown={['a']} selected={new Set()} />,
    );
    expect(screen.queryByRole('button', { name: 'Clean up titles' })).toBeNull();
    unmount();

    vi.mocked(useInlineAiAvailable).mockReturnValue(true);
    vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
    const offline = render(
      <CleanUpTitles container={container([row('a', 'A')])} shown={['a']} selected={new Set()} />,
    );
    expect(screen.queryByRole('button', { name: 'Clean up titles' })).toBeNull();
    offline.unmount();

    vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(true);
    render(<CleanUpTitles container={container([])} shown={[]} selected={new Set()} />);
    expect(screen.queryByRole('button', { name: 'Clean up titles' })).toBeNull();
  });
});
