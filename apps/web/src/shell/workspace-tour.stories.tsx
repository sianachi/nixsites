import type { ReactElement } from 'react';
import { within } from '@testing-library/dom';
import userEvent from '@testing-library/user-event';

import { DemoBanner } from '../demo/demo-banner';
import { WorkspaceTour } from './workspace-tour';

export default { title: 'Nix/Shell/Workspace tour' };

const welcome = (): ReactElement => (
  <WorkspaceTour replay={false} onClose={() => undefined} onCustomize={() => undefined} />
);

export const FirstVisit = { render: welcome };

export const Tour = {
  render: welcome,
  async play({ canvasElement }: { canvasElement: HTMLElement }): Promise<void> {
    const canvas = within(canvasElement);
    await userEvent.click(canvas.getByRole('button', { name: 'Take a tour' }));
    await userEvent.click(canvas.getByRole('button', { name: 'Next' }));
    canvas.getByText('Step 2 of 4');
  },
};

export const Demo = { render: (): ReactElement => <DemoBanner /> };
