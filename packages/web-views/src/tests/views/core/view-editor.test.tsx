import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router';
import { describe, expect, it, vi } from 'vitest';
import { createNixClient, type NixClient } from '@nix/api-client';
import { StatusLine, UndoProvider } from '@nix/ui';
import { ApiClientOverrideProvider } from '@nix/web-platform/api/api-client-provider';
import { aContainer, views } from '@nix/web-collections/testing/container-fixture';
import { aView, item, property, schemaOf } from '@nix/web-collections/testing/view-fixture';
import { StructureActions, StructureDraftProvider } from '../../../core/structure-draft';
import { ViewEditor } from '../../../core/view-editor';

function setup(client?: NixClient) {
  const setViews = vi.fn().mockResolvedValue(null);
  const setDefaultView = vi.fn().mockResolvedValue(null);
  const onClose = vi.fn();
  const container = aContainer({
    schema: schemaOf(
      { ...property('status', 'Status', 'select'), options: ['Open', 'Done'] },
      { ...property('priority', 'Priority', 'select'), options: ['High', 'Low'] },
    ),
    children: [item('one', 'Book venue', 1, { status: 'Open', priority: 'High' })],
    views: views([
      aView({
        id: 'work',
        kind: 'board',
        name: 'Work',
        groupBy: 'status',
        groupOrder: ['Open', 'Done'],
      }),
      aView({ id: 'all', name: 'All' }),
    ]),
    setViews,
    setDefaultView,
  });
  const content = (
    <MemoryRouter>
      <StructureDraftProvider container={container}>
        <ViewEditor container={container} inline open onClose={onClose} />
        <StructureActions onClose={onClose} />
      </StructureDraftProvider>
    </MemoryRouter>
  );
  render(
    client ? (
      <ApiClientOverrideProvider client={client}>
        <UndoProvider>
          {content}
          <StatusLine />
        </UndoProvider>
      </ApiClientOverrideProvider>
    ) : (
      content
    ),
  );
  return { user: userEvent.setup(), setViews, setDefaultView };
}
const select = (name: string) => screen.getByRole('combobox', { name });
const button = (name: string) => screen.getByRole('button', { name });

describe('Views in item settings', () => {
  it('retains the same structure token on a refused row and retries only the inverse', async () => {
    const requests: unknown[] = [];
    const client = createNixClient({
      baseUrl: 'https://nix.test',
      tokens: {
        getAccessToken: () => Promise.resolve(null),
        refreshAccessToken: () => Promise.resolve(null),
      },
      fetch: (_input, init) => {
        const body: unknown = JSON.parse(typeof init?.body === 'string' ? init.body : 'null');
        requests.push(body);
        return Promise.resolve(
          Response.json({
            version: 'v1',
            truncated: false,
            issues: [],
            undoToken: requests.length === 2 ? 'token' : null,
            items:
              requests.length === 3
                ? [
                    {
                      id: 'one',
                      title: 'Book venue',
                      parentId: null,
                      depth: 1,
                      before: {},
                      after: {},
                      issues: ['Check this row.'],
                    },
                  ]
                : [],
          }),
        );
      },
    });
    const { user } = setup(client);
    await user.selectOptions(select('Open as'), 'work');
    await waitFor(() => {
      expect(button('Apply changes')).toBeEnabled();
    });
    await user.click(button('Apply changes'));
    await user.click(await screen.findByRole('button', { name: 'Undo' }));
    expect(await screen.findByText('Check this row.')).toBeVisible();
    await user.click(button('Retry Undo'));
    await waitFor(() => {
      expect(requests.slice(2)).toEqual([{ undoToken: 'token' }, { undoToken: 'token' }]);
    });
  });

  it('previews changed bindings, opening and companion choices before a single apply', async () => {
    const { user, setViews, setDefaultView } = setup();
    const preview = within(screen.getByRole('region', { name: 'View preview' }));
    expect(preview.getByText('Status')).toBeInTheDocument();
    await user.selectOptions(select('Open as'), 'work');
    await user.selectOptions(select('Group by'), 'priority');
    expect(preview.getByText('Priority')).toBeInTheDocument();
    await user.selectOptions(select('Companion view'), 'all');
    await user.selectOptions(select('Placement'), 'beside');
    expect(button('Add a view')).toBeDisabled();
    expect(setViews).not.toHaveBeenCalled();
    expect(setDefaultView).not.toHaveBeenCalled();
    await user.click(button('Apply changes'));
    expect(setViews).toHaveBeenCalledWith(
      [
        expect.objectContaining({
          id: 'work',
          groupBy: 'priority',
          groupOrder: [],
          companionViewId: 'all',
          companionPlacement: 'beside',
        }),
        expect.objectContaining({ id: 'all' }),
      ],
      'work',
    );
  });

  it('keeps the selected view after reorder and restores removed views on discard', async () => {
    const { user, setViews } = setup();
    await user.click(button('Move Work later'));
    expect(select('View to edit')).toHaveValue('work');
    await user.click(button('Remove Work'));
    expect(select('View to edit')).toHaveValue('all');
    await user.click(button('Review'));
    expect(screen.getByRole('list', { name: 'Pending changes' })).toHaveTextContent('Work');
    await user.click(button('Discard'));
    expect(button('Add a view')).toBeEnabled();
    await user.selectOptions(select('View to edit'), 'work');
    expect(screen.getByRole('textbox', { name: 'View name' })).toHaveValue('Work');
    expect(setViews).not.toHaveBeenCalled();
  });
});
