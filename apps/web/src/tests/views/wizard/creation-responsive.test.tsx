import { act, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { App } from '../../../app';
import { setZenMode } from '@nix/web-foundation/lib/zen-mode';
import { renderAt, signedIn } from '@nix/web-editor/testing/render-with-router';
import { stubViewport } from '@nix/web-foundation/testing/stub-viewport';

beforeEach(() => {
  signedIn();
  stubViewport(240);
});

afterEach(() => {
  setZenMode(false);
});

it('names the setup steps and lets the keyboard toggle preview without losing the draft', async () => {
  const user = userEvent.setup();
  renderAt(<App />, '/new/board');
  await screen.findByRole('heading', { name: 'New Board' });

  expect(screen.getAllByRole('main')).toHaveLength(1);
  expect(screen.queryByRole('navigation', { name: 'Creation steps' })).not.toBeInTheDocument();
  await user.click(screen.getByRole('button', { name: 'Customize' }));
  const steps = screen.getByRole('navigation', { name: 'Creation steps' });
  const current = within(steps).getByRole('button', { current: 'step' });
  expect(within(current).getByText('Basics').parentElement).not.toHaveClass('hidden');
  const title = screen.getByRole('textbox', { name: 'Name' });
  await user.clear(title);
  await user.type(title, 'My life plan');
  const preview = screen.getByRole('button', { name: 'Preview' });
  expect(preview).toHaveAttribute('aria-controls', 'creation-studio-preview');
  preview.focus();
  await user.keyboard('{Enter}');
  expect(screen.getByRole('button', { name: 'Hide preview' })).toHaveAttribute(
    'aria-expanded',
    'true',
  );
  expect(title).toHaveValue('My life plan');
  await user.keyboard('{Enter}');
  expect(screen.getByRole('button', { name: 'Preview' })).toHaveAttribute('aria-expanded', 'false');
  expect(screen.getByRole('textbox', { name: 'Name' })).toBe(title);

  await user.click(screen.getByRole('button', { name: 'Preview' }));
  expect(screen.getByRole('button', { name: 'Create Board' })).toBeVisible();
  await user.click(screen.getByRole('button', { name: 'Hide preview' }));

  expect(screen.getByRole('dialog', { name: 'New Board' })).toBeVisible();
  expect(screen.getByRole('region', { name: 'Guided setup' })).toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'Continue' })).toBeInTheDocument();
});

it('opens setup above a workspace already in Zen mode', async () => {
  setZenMode(true);
  renderAt(<App />, '/new/board');
  const studio = await screen.findByRole('dialog', { name: 'New Board' });
  expect(within(studio).getByRole('region', { name: 'Guided setup' })).toBeVisible();
  expect(screen.getByRole('button', { name: 'Exit Zen mode' })).toBeInTheDocument();
});

it.each([390, 820, 1280])(
  'returns from an expanded preview to the same draft at %ipx',
  async (width) => {
    stubViewport(width, { touch: width < 1280 });
    const user = userEvent.setup();
    renderAt(<App />, '/new/board');
    const title = await screen.findByRole('textbox', { name: 'Name' });
    await user.clear(title);
    await user.type(title, 'Launch plan');
    expect(screen.getByText(/Groups cards by Status\. Adds Status as a new field\./)).toBeVisible();
    const toggle = screen.getByRole('button', { name: 'Preview' });
    const live = screen.getByLabelText('Live preview');
    await user.click(toggle);
    expect(screen.getByLabelText('Live preview')).toBe(live);
    await user.keyboard('{Escape}');
    expect(toggle).toHaveFocus();
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
    expect(title).toHaveValue('Launch plan');
    expect(screen.getByRole('textbox', { name: 'Name' })).toBe(title);
  },
);

it('lets the system back gesture close just the expanded preview', async () => {
  const user = userEvent.setup();
  renderAt(<App />, '/new/calendar');
  const preview = await screen.findByRole('button', { name: 'Preview' });
  await user.click(preview);
  expect(preview).toHaveAttribute('aria-expanded', 'true');
  act(() => {
    window.history.back();
  });
  await waitFor(() => {
    expect(preview).toHaveAttribute('aria-expanded', 'false');
  });
  expect(screen.getByRole('heading', { name: 'New Calendar' })).toBeVisible();
});

it('reserves the visual viewport for editing above the software keyboard in tablet landscape', async () => {
  stubViewport(1180, { touch: true, portrait: false });
  const viewport = Object.assign(new EventTarget(), { height: 820, scale: 1, offsetTop: 0 });
  vi.stubGlobal('innerHeight', 820);
  vi.stubGlobal('visualViewport', viewport);
  vi.stubGlobal('scrollTo', vi.fn());
  renderAt(<App />, '/new/board');
  const title = await screen.findByRole('textbox', { name: 'Name' });
  const reveal = vi.spyOn(title, 'scrollIntoView');
  act(() => {
    title.focus();
    viewport.height = 410;
    viewport.dispatchEvent(new Event('resize'));
  });
  await waitFor(() => {
    expect(title.closest('[data-keyboard-visible]')).toHaveStyle({ height: '410px' });
    expect(reveal).toHaveBeenCalledWith({ block: 'nearest', inline: 'nearest' });
  });
  expect(title).toHaveFocus();
  act(() => {
    title.blur();
  });
  await waitFor(() => {
    expect(title.closest('[data-keyboard-visible]')).toBeNull();
  });
});
