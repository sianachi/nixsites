import type { ReactElement } from 'react';
import { MemoryRouter } from 'react-router';
import { within } from '@testing-library/dom';
import userEvent from '@testing-library/user-event';

import { DEMO_ENTRY } from '../demo/demo-core';
import { DemoGuide } from '../demo/demo-guide';

export default { title: 'Nix/Shell/Demo guide' };

export const FirstChallenge = {
  render: (): ReactElement => (
    <MemoryRouter initialEntries={[DEMO_ENTRY]}>
      <DemoGuide column="To do" deadline={null} briefEdited={false} />
    </MemoryRouter>
  ),
  async play({ canvasElement }: { canvasElement: HTMLElement }): Promise<void> {
    const guide = within(within(canvasElement).getByRole('complementary', { name: 'Demo' }));
    const popup = within(guide.getByRole('dialog', { name: 'Demo challenges' }));
    await userEvent.click(popup.getByRole('button', { name: 'Dismiss challenge' }));
    await userEvent.click(popup.getByRole('button', { name: 'Close challenges' }));
    await userEvent.click(guide.getByRole('button', { name: 'Challenges' }));
    guide.getByText(/Change its deadline/);
  },
};
