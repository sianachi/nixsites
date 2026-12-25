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
    <DemoProjectToggle presentation={{ simple: true, tour: null, note: false, toggle: noop }} />
  ),
};
export const DemoIntroduction = {
  render: (): ReactElement => <DemoWelcome onStart={noop} onClose={noop} onCustomize={noop} />,
};
export const DemoNote = {
  render: (): ReactElement => (
    <DemoWalkthrough tour={{ step: 'note', back: null, next: noop, finish: noop }} tasks={[]} />
  ),
};
export const DemoTask = {
  render: (): ReactElement => (
    <DemoWalkthrough
      tour={{ step: 'checklist', back: noop, next: noop, finish: noop }}
      tasks={[storyItem('food', 'Sandwiches', 1, { group: 'You' })]}
    />
  ),
};
export const DemoBoard = {
  render: (): ReactElement => (
    <DemoWalkthrough
      tour={{ step: 'board', back: noop, next: noop, finish: noop }}
      tasks={[storyItem('food', 'Sandwiches', 1, { done: true, group: 'You' })]}
    />
  ),
};
export const DarkDemoIntroduction = { ...DemoIntroduction, globals: { ground: 'dark' } };
export const DarkDemoTask = { ...DemoTask, globals: { ground: 'dark' } };
export const DarkDemoNote = { ...DemoNote, globals: { ground: 'dark' } };
export const DarkDemoBoard = { ...DemoBoard, globals: { ground: 'dark' } };
