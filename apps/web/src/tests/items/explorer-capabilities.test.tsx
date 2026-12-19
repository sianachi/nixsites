import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { expect, it } from 'vitest';

import { item, stubCoreApi } from '@nix/web-foundation/testing/api-stub';
import { renderAt, signedIn } from '@nix/web-editor/testing/render-with-router';
import { stubViewport } from '@nix/web-foundation/testing/stub-viewport';
import { App } from '../../app';

it.each([true, false])(
  'the Explorer honours the public links setting (%s)',
  async (publicLinks) => {
    signedIn();
    stubViewport(true);
    const note = item({ id: '1e1e1e1e-1111-4111-8111-1e1e1e1e1e1e', title: 'Shared memo' });
    stubCoreApi({ items: [note], publicLinks });
    renderAt(<App />);

    const tree = await screen.findByRole('list', { name: 'Items' });
    await userEvent.click(
      await within(tree).findByRole('button', { name: 'Actions for Shared memo' }),
    );
    const menu = within(screen.getByRole('menu', { name: 'Actions for Shared memo' }));
    const action = { name: 'Share public link…' };
    if (publicLinks) expect(await menu.findByRole('menuitem', action)).toBeVisible();
    else expect(menu.queryByRole('menuitem', action)).toBeNull();
  },
);
