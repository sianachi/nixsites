import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';

import { Button } from '@nix/ui';
import { STRUCTURED_RECIPES } from '@nix/structure-spec';
import { ViewTypePicker } from '@nix/web-views/core/view-type-picker';

function setup() {
  const onChoose = vi.fn();
  render(
    <ViewTypePicker
      trigger={(trigger) => <Button {...trigger}>Add view</Button>}
      onChoose={onChoose}
    />,
  );
  return { onChoose, user: userEvent.setup() };
}

describe('the view type picker', () => {
  it('highlights the best match after a new search even when the previous choice was lower down', async () => {
    const { user, onChoose } = setup();
    await user.click(screen.getByRole('button', { name: 'Add view' }));
    await user.keyboard('{ArrowDown}list');
    expect(screen.getAllByRole('option')[0]).toHaveAccessibleName(/^List/);
    expect(screen.getAllByRole('option')[0]).toHaveAttribute('aria-selected', 'true');
    await user.keyboard('{Enter}');
    expect(onChoose).toHaveBeenCalledWith(expect.objectContaining({ id: 'list' }));
  });

  it('lists every view kind the menu offered, under the recipes group headings', async () => {
    const { user } = setup();
    await user.click(screen.getByRole('button', { name: 'Add view' }));

    const kinds = new Set(STRUCTURED_RECIPES.map((recipe) => recipe.viewKind));
    expect(screen.getAllByRole('option')).toHaveLength(kinds.size);
    expect(screen.getByRole('group', { name: 'Organise' })).toBeVisible();
    expect(screen.queryByText(/suggest/i)).not.toBeInTheDocument();
  });

  it('finds a view by a word people type and chooses it with Enter', async () => {
    const { user, onChoose } = setup();
    await user.click(screen.getByRole('button', { name: 'Add view' }));
    await user.keyboard('kanban');

    expect(screen.getAllByRole('option')).toHaveLength(1);
    await user.keyboard('{Enter}');
    expect(onChoose).toHaveBeenCalledWith(expect.objectContaining({ id: 'board' }));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('offers Graph, found by a word like network', async () => {
    const { user, onChoose } = setup();
    await user.click(screen.getByRole('button', { name: 'Add view' }));
    await user.keyboard('network{Enter}');

    expect(onChoose).toHaveBeenCalledWith(expect.objectContaining({ id: 'graph' }));
  });

  it('ranks a label prefix before a description match', async () => {
    const { user } = setup();
    await user.click(screen.getByRole('button', { name: 'Add view' }));
    await user.keyboard('chart');

    expect(screen.getAllByRole('option')[0]).toHaveAccessibleName(/^Chart/);
  });

  it('says so, once, when nothing matches', async () => {
    const { user } = setup();
    await user.click(screen.getByRole('button', { name: 'Add view' }));
    await user.keyboard('zzzz');

    expect(screen.queryAllByRole('option')).toHaveLength(0);
    expect(screen.getByText('No view matches "zzzz"')).toBeVisible();
  });
});
