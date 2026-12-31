import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, expect, it, vi } from 'vitest';
import { aView } from '@nix/web-collections/testing/view-fixture';
import { renderAt, signedIn } from '@nix/web-editor/testing/render-with-router';
import { item, stubCoreApi, STUB_AI_ON } from '@nix/web-foundation/testing/api-stub';
import { requestUrl } from '@nix/web-foundation/testing/request-url';
import { stubViewport } from '@nix/web-foundation/testing/stub-viewport';
import { App } from '../../app';

const parent = item({
  id: '319fe4e9-5de4-4561-842c-0c4f76f7f5d4',
  title: 'Product launch',
  hasChildren: true,
});
const child = item({
  id: '419fe4e9-5de4-4561-842c-0c4f76f7f5d4',
  parentId: parent.id,
  title: 'Landing page',
  properties: { status: 'Doing' },
});
const status = {
  key: 'status',
  label: 'Status',
  type: 'select',
  options: ['Doing', 'Done'],
  required: false,
};
const list = aView({ id: 'list', name: 'List' });
const board = aView({ id: 'board', name: 'Board', kind: 'board', groupBy: status.key });

function setup(views = [list, board], aiOn = true) {
  return stubCoreApi({
    ...(aiOn ? { petSettings: STUB_AI_ON } : {}),
    items: [parent, child],
    views: { [parent.id]: { views, default: views.length > 0 ? 'list' : 'document' } },
    schemas: { [parent.id]: { properties: [status], declared: [status], inherit: true } },
  });
}

beforeEach(() => {
  signedIn();
  stubViewport(true);
});

it('opens the existing guided setup from the view bar of a plain note', async () => {
  setup([]);
  const user = userEvent.setup();
  renderAt(<App />, `/?item=${parent.id}`);
  await user.click(await screen.findByRole('button', { name: 'Add view' }));
  await user.click(await screen.findByRole('option', { name: /^List/ }));
  expect(await screen.findByRole('textbox', { name: 'Name' })).toBeVisible();
});

it('edits an inactive view directly without changing the active tab or default', async () => {
  setup();
  const user = userEvent.setup();
  renderAt(<App />, `/?item=${parent.id}`);
  const tabs = within(await screen.findByRole('navigation', { name: 'Views' }));
  await user.click(await tabs.findByRole('button', { name: 'Board options' }));
  await user.click(await screen.findByRole('menuitem', { name: 'Edit view settings' }));
  const dialog = within(await screen.findByRole('dialog', { name: 'Item settings' }));
  expect(await dialog.findByRole('combobox', { name: 'View to edit' })).toHaveValue(board.id);
  expect(dialog.getByRole('combobox', { name: 'Open as' })).toHaveValue(list.id);
  const name = dialog.getByRole('textbox', { name: 'View name' });
  await user.clear(name);
  await user.type(name, 'Workflow');
  expect(dialog.getByRole('combobox', { name: 'View to edit' })).toHaveDisplayValue(/Workflow/);
  await user.click(dialog.getByRole('button', { name: 'Discard' }));
  expect(name).toHaveValue(board.name);
  await user.click(dialog.getByRole('button', { name: 'Close' }));
  await waitFor(() => {
    expect(screen.queryByRole('dialog', { name: 'Item settings' })).toBeNull();
  });
  expect(tabs.getByRole('button', { name: 'List' })).toHaveAttribute('aria-current', 'page');
});

it.each([390, 768])('edits the current view from the compact menu at %i px', async (width) => {
  stubViewport(width, { touch: true, portrait: true });
  setup();
  const user = userEvent.setup();
  renderAt(<App />, `/?item=${parent.id}&view=${board.id}`);
  await user.click(await screen.findByRole('button', { name: 'View settings' }));
  await user.click(await screen.findByRole('menuitem', { name: 'Edit view settings' }));
  const dialog = within(await screen.findByRole('dialog', { name: 'Item settings' }));
  expect(await dialog.findByRole('textbox', { name: 'View name' })).toHaveValue(board.name);
  expect(dialog.getByRole('combobox', { name: 'Open as' })).toHaveValue(list.id);
});

it('hides, restores and removes a different view without leaving the selected view', async () => {
  setup();
  const user = userEvent.setup();
  renderAt(<App />, `/?item=${parent.id}`);
  const tabs = within(await screen.findByRole('navigation', { name: 'Views' }));
  await user.click(await tabs.findByRole('button', { name: 'Board options' }));
  await user.click(await screen.findByRole('menuitem', { name: 'Hide from tabs' }));
  expect(tabs.queryByRole('button', { name: 'Board' })).not.toBeInTheDocument();
  expect(tabs.getByRole('button', { name: 'List' })).toHaveAttribute('aria-current', 'page');
  await user.click(tabs.getByRole('button', { name: 'List options' }));
  await user.click(await screen.findByRole('menuitem', { name: 'Show Board' }));
  await user.click(tabs.getByRole('button', { name: 'Board options' }));
  await user.click(await screen.findByRole('menuitem', { name: 'Remove view' }));
  await waitFor(() =>
    expect(tabs.queryByRole('button', { name: 'Board' })).not.toBeInTheDocument(),
  );
  const serve = globalThis.fetch;
  let refused = false;
  vi.stubGlobal('fetch', (input: RequestInfo | URL, init?: RequestInit) => {
    const url = requestUrl(input);
    const method = init?.method ?? (input instanceof Request ? input.method : 'GET');
    if (!refused && method === 'PUT' && url.endsWith('/views')) {
      refused = true;
      return Promise.resolve(
        Response.json({ code: 'conflict', detail: 'Reload and retry.' }, { status: 409 }),
      );
    }
    return serve(input, init);
  });
  const notice = (await screen.findByText('Removed Board')).closest('[role="status"]');
  if (!(notice instanceof HTMLElement)) throw new Error('Missing Undo notice');
  await user.click(within(notice).getByRole('button', { name: /^Undo/ }));
  await waitFor(() => {
    expect(refused).toBe(true);
  });
  expect(tabs.queryByRole('button', { name: 'Board' })).toBeNull();
  await user.click(await screen.findByRole('button', { name: 'Retry Undo' }));
  expect(await tabs.findByRole('button', { name: 'Board' })).toBeVisible();
  expect(tabs.getByRole('button', { name: 'List' })).toHaveAttribute('aria-current', 'page');
});

it('can open the hidden Document from Item actions and restore its tab', async () => {
  setup();
  const user = userEvent.setup();
  renderAt(<App />, `/?item=${parent.id}`);
  const tabs = within(await screen.findByRole('navigation', { name: 'Views' }));
  await user.click(await tabs.findByRole('button', { name: 'Document options' }));
  expect(screen.queryByRole('menuitem', { name: 'Edit view settings' })).not.toBeInTheDocument();
  expect(screen.queryByRole('menuitem', { name: 'Remove view' })).not.toBeInTheDocument();
  await user.click(await screen.findByRole('menuitem', { name: 'Hide from tabs' }));
  expect(tabs.queryByRole('button', { name: 'Document' })).not.toBeInTheDocument();
  await user.click(screen.getByRole('button', { name: 'Item actions' }));
  await user.click(await screen.findByRole('menuitem', { name: 'Open document' }));
  expect(await screen.findByRole('button', { name: 'Bold' })).toBeVisible();
  await user.click(tabs.getByRole('button', { name: 'List options' }));
  await user.click(await screen.findByRole('menuitem', { name: 'Show Document' }));
  expect(tabs.getByRole('button', { name: 'Document' })).toHaveAttribute('aria-current', 'page');
});

it('requests suggestions with field definitions and saves only a suggestion the user previews and adds', async () => {
  setup();
  const fetch = globalThis.fetch;
  const writes: unknown[] = [];
  const requests: unknown[] = [];
  vi.stubGlobal('fetch', (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    if (url.endsWith('/pets/inline')) {
      requests.push(JSON.parse(typeof init?.body === 'string' ? init.body : '{}'));
      const text = JSON.stringify([
        {
          name: 'In progress',
          reason: 'Focus on tasks under way.',
          kind: 'list',
          filter: { key: 'status', values: ['Doing'] },
        },
        { name: 'Invalid', reason: 'Unknown field.', kind: 'board', groupBy: 'unknown' },
      ]);
      return Promise.resolve(
        new Response(`event: done\ndata: ${JSON.stringify({ text })}\n\n`, {
          headers: { 'content-type': 'text/event-stream' },
        }),
      );
    }
    if (url.endsWith('/views') && init?.method === 'PUT') {
      writes.push(JSON.parse(typeof init.body === 'string' ? init.body : '{}'));
    }
    return fetch(input, init);
  });
  const user = userEvent.setup();
  renderAt(<App />, `/?item=${parent.id}`);
  await user.click(await screen.findByRole('button', { name: 'Ask AI' }));
  const suggestions = within(await screen.findByRole('dialog', { name: 'Suggested views' }));
  await user.click(await suggestions.findByRole('button', { name: /In progress/ }));
  const preview = within(await screen.findByRole('region', { name: 'Suggested view preview' }));
  expect(preview.getByText('Landing page')).toBeVisible();
  expect(requests).toHaveLength(1);
  expect(JSON.stringify(requests[0])).toContain('status');
  expect(JSON.stringify(requests[0])).not.toContain('Landing page');
  expect(writes).toHaveLength(0);
  await user.click(screen.getByRole('button', { name: 'Add suggested view' }));
  const tab = await screen.findByRole('button', { name: 'In progress' });
  await waitFor(() => expect(tab).toHaveAttribute('aria-current', 'page'));
  expect(writes).toHaveLength(1);
  expect(writes[0]).toHaveProperty('default', 'list');
  expect(writes[0]).toHaveProperty('views.2.name', 'In progress');
  expect(writes[0]).toHaveProperty('views.2.kind', 'list');
});

it('offers no Ask AI suggestions while AI is not configured, and keeps Add view', async () => {
  setup([list, board], false);
  renderAt(<App />, `/?item=${parent.id}`);
  expect(await screen.findByRole('button', { name: /Add view/ })).toBeVisible();
  expect(screen.queryByRole('button', { name: 'Ask AI' })).not.toBeInTheDocument();
});

it('opens the selected field and view from the overview and shows the pending name', async () => {
  setup();
  const user = userEvent.setup();
  renderAt(<App />, `/?item=${parent.id}`);
  await user.click(await screen.findByRole('button', { name: 'Item settings' }));
  const panel = within(await screen.findByRole('dialog', { name: 'Item settings' }));
  await user.click(await panel.findByRole('button', { name: 'Edit field Status' }));
  expect(await panel.findByRole('textbox', { name: 'Name' })).toHaveValue('Status');
  await user.click(panel.getByRole('button', { name: 'This item' }));
  await user.click(await panel.findByRole('button', { name: 'Edit view Board' }));
  const name = await panel.findByRole('textbox', { name: 'View name' });
  expect(name).toHaveValue('Board');
  await user.clear(name);
  await user.type(name, 'Launch');
  await user.click(panel.getByRole('button', { name: 'This item' }));
  expect(await panel.findByRole('button', { name: 'Edit view Launch' })).toBeVisible();
  expect(panel.getByRole('button', { name: 'Add view' })).toBeDisabled();
  await user.click(panel.getByRole('button', { name: 'Add field' }));
  expect(await panel.findByRole('textbox', { name: 'Name' })).toHaveValue('');
  expect(panel.getByRole('textbox', { name: 'Name' })).toHaveFocus();
});

it('compares layouts on real children and remembers the title and default choice', async () => {
  setup();
  const user = userEvent.setup();
  renderAt(<App />, `/?item=${parent.id}`);
  const settings = await screen.findByRole('button', { name: 'Item settings' });
  await user.click(settings);
  const panel = within(await screen.findByRole('dialog', { name: 'Item settings' }));
  await user.click(await panel.findByRole('button', { name: 'Add view' }));
  const wizard = () => within(screen.getByRole('dialog', { name: /^Add .* view$/ }));
  expect(await screen.findByRole('dialog', { name: 'Add Board view' })).toBeVisible();
  expect(settings).toBeInTheDocument();
  const title = wizard().getByRole('textbox', { name: 'Name' });
  await user.clear(title);
  await user.type(title, 'Launch');
  const preview = () => within(screen.getByRole('complementary', { name: 'Live preview' }));
  expect(await preview().findByText('Landing page')).toBeVisible();
  expect(preview().getByText('Doing (1)')).toBeVisible();
  const makeDefault = screen.getByRole('checkbox', { name: 'Make default' });
  expect(makeDefault).not.toBeChecked();
  await user.click(makeDefault);
  await user.click(wizard().getByRole('button', { name: 'List' }));
  expect(await screen.findByRole('button', { name: 'List', pressed: true })).toBeVisible();
  expect(screen.getByRole('textbox', { name: 'Name' })).toHaveValue('Launch');
  expect(screen.getByRole('checkbox', { name: 'Make default' })).toBeChecked();
  expect(screen.getByRole('button', { name: 'List', pressed: true })).toHaveFocus();
  expect(await preview().findByText('Landing page')).toBeVisible();
  expect(preview().queryByText('Doing (1)')).toBeNull();
  await user.click(wizard().getByRole('button', { name: 'Board' }));
  expect(await screen.findByRole('button', { name: 'Board', pressed: true })).toBeVisible();
  expect(await preview().findByText('Doing (1)')).toBeVisible();
  await user.click(wizard().getByRole('button', { name: 'Cancel guided setup' }));
  await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  expect(screen.getByRole('button', { name: 'Item settings' })).toBe(settings);
});
