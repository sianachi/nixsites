import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { UndoProvider, StatusLine } from '@nix/ui';
import { describe, expect, it, vi } from 'vitest';

import { ItemHeader } from '../../pages/editor/item-header';
import type { ShellContext } from '../../shell/shell-context';

function setup(titleInBody = false) {
  const rename = vi.fn<ShellContext['tree']['rename']>().mockResolvedValue({ refusal: null });
  const tree = { breadcrumbs: () => [], rename } as unknown as ShellContext['tree'];
  render(
    <UndoProvider>
      <ItemHeader
        reading={false}
        titleInBody={titleInBody}
        trailing={null}
        tree={tree}
        itemId="n1"
        title="Plan"
        bodyKind="note"
        onNavigate={vi.fn()}
        onCommit={vi.fn()}
      />
      <StatusLine />
    </UndoProvider>,
  );
  return { rename };
}

describe('item header rename', () => {
  it('renames on blur and can be undone', async () => {
    const user = userEvent.setup();
    const { rename } = setup();
    const input = screen.getByRole('textbox', { name: 'Note title' });
    await user.clear(input);
    await user.type(input, 'Plan B{Enter}');
    expect(rename).toHaveBeenCalledWith('n1', 'Plan B');
    await user.click(await screen.findByRole('button', { name: /undo/i }));
    expect(rename).toHaveBeenLastCalledWith('n1', 'Plan');
  });

  it.each([true, false])(
    'keeps a refused title editable and registers Undo only after a successful retry (heading %s)',
    async (heading) => {
      const user = userEvent.setup();
      const { rename } = setup(heading);
      rename.mockResolvedValueOnce({ refusal: 'Duplicate title' });
      if (heading) await user.click(screen.getByRole('button', { name: 'Rename note' }));
      const field = screen.getByRole('textbox', { name: 'Note title' });
      await user.clear(field);
      await user.type(field, 'Budget{Enter}');
      expect(await screen.findByRole('alert')).toHaveTextContent('Duplicate title');
      const retry = screen.getByRole('textbox', { name: 'Note title' });
      expect(retry).toHaveFocus();
      expect(retry).toHaveValue('Budget');
      expect(screen.queryByRole('button', { name: 'Undo' })).toBeNull();
      await user.clear(retry);
      await user.type(retry, 'Budget 2{Enter}');
      expect(rename).toHaveBeenLastCalledWith('n1', 'Budget 2');
      expect(screen.queryByRole('alert')).toBeNull();
      rename.mockResolvedValueOnce({ refusal: 'Locked' });
      await user.click(await screen.findByRole('button', { name: 'Undo' }));
      expect(await screen.findByText('Locked')).toBeVisible();
      await user.click(screen.getByRole('button', { name: 'Retry Undo' }));
      expect(rename).toHaveBeenLastCalledWith('n1', 'Plan');
      expect(rename).toHaveBeenCalledTimes(4);
    },
  );

  it('Escape reverts without saving', async () => {
    const user = userEvent.setup();
    const { rename } = setup();
    const input = screen.getByRole('textbox', { name: 'Note title' });
    await user.type(input, 'x{Escape}');
    expect(rename).not.toHaveBeenCalled();
    expect(input).toHaveValue('Plan');
  });

  it('refuses an empty title and says why', async () => {
    const user = userEvent.setup();
    const { rename } = setup();
    const input = screen.getByRole('textbox', { name: 'Note title' });
    await user.clear(input);
    await user.tab();
    expect(rename).not.toHaveBeenCalled();
    expect(input).toHaveValue('Plan');
    expect(screen.getByText('A note needs a title')).toBeInTheDocument();
  });

  it('keeps the title editable when the matching heading already shows in the document', async () => {
    const user = userEvent.setup();
    const { rename } = setup(true);
    expect(screen.queryByRole('textbox', { name: 'Note title' })).not.toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Rename note' }));
    const input = screen.getByRole('textbox', { name: 'Note title' });
    expect(input).toHaveValue('Plan');
    expect(input).toHaveFocus();
    await user.type(input, 'Renamed plan{Enter}', { skipClick: true });
    expect(rename).toHaveBeenCalledWith('n1', 'Renamed plan');
  });
});
