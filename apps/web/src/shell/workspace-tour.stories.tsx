import type { ReactElement } from 'react';
import { within } from '@testing-library/dom';
import userEvent from '@testing-library/user-event';

import { DemoBanner } from '../demo/demo-banner';
import { DemoProjectToggle, DemoWelcome, DemoWalkthrough } from '../demo/demo-walkthrough';
import { storyItem } from '@nix/web-collections/core/story-container';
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

const noop = (): void => undefined;
export const DemoProject = {
  render: (): ReactElement => (
    <DemoProjectToggle board={{ simple: true, tour: null, listPreview: null, toggle: noop }} />
  ),
};
export const DemoIntroduction = {
  render: (): ReactElement => <DemoWelcome onStart={noop} onClose={noop} onCustomize={noop} />,
};
export const DemoTask = {
  render: (): ReactElement => (
    <DemoWalkthrough
      tour={{ inList: false, showList: noop, finish: noop }}
      tasks={[storyItem('press', 'Press kit', 1, { status: 'To do' })]}
    />
  ),
};
export const DemoList = {
  render: (): ReactElement => (
    <DemoWalkthrough
      tour={{ inList: true, showList: noop, finish: noop }}
      tasks={[storyItem('press', 'Press kit', 1, { status: 'Done' })]}
    />
  ),
};
export const DarkDemoIntroduction = { ...DemoIntroduction, globals: { ground: 'dark' } };
export const DarkDemoTask = { ...DemoTask, globals: { ground: 'dark' } };
export const DarkDemoList = { ...DemoList, globals: { ground: 'dark' } };
