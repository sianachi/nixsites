import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, expect, it } from 'vitest';
import { App } from '../../app';
import { item, stubCoreApi } from '@nix/web-foundation/testing/api-stub';
import { renderAt, signedIn } from '@nix/web-editor/testing/render-with-router';
import { stubViewport } from '@nix/web-foundation/testing/stub-viewport';

const note = item({ id: 'aaaaaaaa-1111-4111-8111-aaaaaaaaaaaa', title: 'Tablet document' });
beforeEach(() => {
  signedIn();
  stubCoreApi({ items: [note] });
});

it.each([
  [768, true],
  [820, true],
  [912, true],
  [820, false],
] as const)(
  'keeps the navigation rail, drawer toggle and document tabs at %ipx (touch %s)',
  async (width, touch) => {
    stubViewport(width, { touch });
    renderAt(<App />, `/?item=${note.id}`);
    await screen.findByRole('textbox', { name: 'Note title' });
    expect(screen.queryByRole('button', { name: 'Children' })).not.toBeInTheDocument();
    expect(screen.getByRole('tablist', { name: 'Open documents' })).toBeInTheDocument();
    expect(screen.queryByRole('complementary', { name: 'Explorer' })).not.toBeInTheDocument();
    const navigation = screen.getByRole('navigation', { name: 'Destinations' });
    expect(within(navigation).getByRole('link', { name: 'Homebase' })).toBeVisible();
    expect(screen.queryByRole('navigation', { name: 'Mobile navigation' })).toBeNull();
    await userEvent.click(screen.getByRole('button', { name: 'Show the Explorer' }));
    expect(await screen.findByRole('button', { name: 'Tablet document' })).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Close the Explorer' }));
    expect(screen.getByRole('textbox', { name: 'Note title' })).toBeVisible();
  },
);

it.each([768, 1024, 1180])(
  'opens tablet settings as a dismissible overlay at %ipx',
  async (width) => {
    stubViewport(width, { touch: true, portrait: width < 1024 });
    renderAt(<App />, `/?item=${note.id}`);
    await screen.findByRole('textbox', { name: 'Note title' });
    expect(screen.queryByRole('button', { name: 'Children' })).not.toBeInTheDocument();
    expect(screen.queryByRole('complementary', { name: 'Item settings' })).not.toBeInTheDocument();
    const settings = await screen.findByRole('button', { name: 'Item settings' });
    await userEvent.click(settings);
    const dialog = screen.getByRole('dialog', { name: 'Item settings' });
    expect(within(dialog).getByRole('complementary', { name: 'Item settings' })).toBeVisible();
    if (width === 1024) window.history.back();
    else await userEvent.click(within(dialog).getByRole('button', { name: 'Close' }));
    await waitFor(() => expect(settings).toHaveFocus());
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(screen.getByRole('textbox', { name: 'Note title' })).toHaveValue('Tablet document');
  },
);

it('retains a fixed workspace and removes the bottom bar on landscape tablets', async () => {
  stubViewport(1024, { touch: true, portrait: false });
  renderAt(<App />, `/?item=${note.id}`);
  expect(await screen.findByRole('complementary', { name: 'Explorer' })).toBeVisible();
  expect(screen.queryByRole('navigation', { name: 'Mobile navigation' })).not.toBeInTheDocument();
});

it.each([
  [820, true, 'touch'],
  [1180, false, 'touch'],
  [390, true, undefined],
  [800, true, undefined],
])('sets data-layout for a %ipx touch screen (portrait %s)', async (width, portrait, expected) => {
  stubViewport(width, { touch: width !== 800, portrait });
  renderAt(<App />, `/?item=${note.id}`);
  await screen.findByRole('textbox', { name: 'Note title' });
  expect(document.documentElement.dataset.layout).toBe(expected);
});
