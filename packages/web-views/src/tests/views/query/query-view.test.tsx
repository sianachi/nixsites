import { createNixClient } from '@nix/api-client';
import { StatusLine, UndoProvider } from '@nix/ui';
import { onNotice, type Notice } from '@nix/web-foundation/lib/notices';
import { fireEvent, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { renderAt, signedIn } from '@nix/web-editor/testing/render-with-router';
import { aContainer } from '@nix/web-collections/testing/container-fixture';
import { aView } from '@nix/web-collections/testing/view-fixture';
import { ApiClientOverrideProvider } from '@nix/web-platform/api/api-client-provider';
import type { View } from '@nix/web-collections/core/container-model';
import { QueryView } from '../../../query/query-view';
import { ViewTools } from '../../../core/view-tools';
import { useViewState } from '@nix/web-collections/core/view-state';
import {
  hiddenItemsKey,
  readHiddenItems,
  writeHiddenItems,
} from '@nix/web-foundation/lib/view-hidden-items';

/**
 * The query view, driven against a stubbed run endpoint: the five states, the container names on
 * the rows, and the truncation sentence. The rows come from the server rather than from
 * `container.children`, which is the kind's whole point - so the stub is the endpoint, not the
 * container.
 */

const SMART_LIST = 'aaaaaaaa-1111-4111-8111-aaaaaaaaaaaa';
const ROW_ONE = 'bbbbbbbb-2222-4222-8222-bbbbbbbbbbbb';
const ROW_TWO = 'cccccccc-3333-4333-8333-cccccccccccc';
const WORKSPACE = 'dddddddd-4444-4444-8444-dddddddddddd';
const TRACKER = 'eeeeeeee-5555-4555-8555-eeeeeeeeeeee';
const ME = 'ffffffff-6666-4666-8666-ffffffffffff';

vi.mock('@nix/web-workspaces/workspaces/workspace-context', () => ({
  useWorkspace: () => ({ workspaceId: WORKSPACE }),
  useOptionalWorkspace: () => ({ workspaceId: WORKSPACE }),
}));

const OVERDUE_VIEW: View = aView({
  id: 'query',
  name: 'Overdue',
  kind: 'query',
  filters: [
    { property: 'due', operator: 'before', value: 'today' },
    { property: 'done', operator: 'not-equals', value: 'true' },
  ],
});

function row(id: string, title: string, due: string): unknown {
  return {
    id,
    workspaceId: WORKSPACE,
    containerId: TRACKER,
    containerTitle: 'Tracker',
    title,
    type: 'note',
    properties: { title, due },
  };
}

const DONE = {
  key: 'completion',
  label: 'Done',
  type: 'completion' as const,
  options: [],
  required: false,
};
const DUE_DATE = {
  key: 'due_date',
  label: 'Due date',
  type: 'due_date' as const,
  options: [],
  required: false,
};
const DUE = { key: 'due', label: 'Due', type: 'date' as const, options: [], required: false };

/** `rowSchemas` maps a row container's id to the properties it declares; others answer 404. */
function stubRun(
  body: unknown,
  status = 200,
  rowSchemas: Readonly<Record<string, readonly unknown[]>> = {},
): void {
  vi.stubGlobal(
    'fetch',
    vi.fn((input: string | URL) => {
      const url = typeof input === 'string' ? input : input.href;
      const schemaOf = /\/items\/([^/]+)\/schema/.exec(url)?.[1];
      if (schemaOf !== undefined) {
        const declared = rowSchemas[schemaOf];
        return Promise.resolve(
          declared === undefined
            ? new Response('{}', {
                status: 404,
                headers: { 'content-type': 'application/problem+json' },
              })
            : new Response(JSON.stringify({ properties: declared, declared, inherit: true }), {
                status: 200,
                headers: { 'content-type': 'application/json' },
              }),
        );
      }
      if (url.endsWith('/api/v1/me')) {
        return Promise.resolve(
          new Response(
            JSON.stringify({
              id: ME,
              tenantId: WORKSPACE,
              displayName: 'Me',
              email: null,
              isTenantAdministrator: false,
            }),
            { status: 200, headers: { 'content-type': 'application/json' } },
          ),
        );
      }
      if (/\/items\/[^/]+\/properties$/.test(url)) {
        return Promise.resolve(
          new Response(
            JSON.stringify({
              id: ROW_ONE,
              workspaceId: WORKSPACE,
              parentId: null,
              type: 'note',
              title: 'x',
              hasChildren: false,
              seq: 1,
              lifecycleState: 'active',
              properties: {},
              createdAt: '2026-08-01T00:00:00Z',
              updatedAt: '2026-08-01T00:00:00Z',
            }),
            { status: 200, headers: { 'content-type': 'application/json' } },
          ),
        );
      }
      if (!url.includes('/query?view=')) {
        return Promise.reject(new Error(`Unexpected request: ${url}`));
      }
      return Promise.resolve(
        new Response(JSON.stringify(body), {
          status,
          headers: {
            'content-type': status >= 400 ? 'application/problem+json' : 'application/json',
          },
        }),
      );
    }),
  );
}

function results(rows: readonly unknown[], truncated = false): unknown {
  return {
    itemId: SMART_LIST,
    viewId: 'query',
    today: '2026-08-15',
    results: rows,
    limit: 500,
    truncated,
  };
}

function renderQueryView(
  view: View = OVERDUE_VIEW,
  onOpen = vi.fn(),
  url = '/',
  container = aContainer({ itemId: SMART_LIST }),
  onOpenWithRows?: (id: string, rows: readonly string[]) => void,
): ReturnType<typeof vi.fn> {
  const client = createNixClient({
    baseUrl: window.location.origin,
    tokens: {
      getAccessToken: () => Promise.resolve('query-view-test-token'),
      refreshAccessToken: () => Promise.resolve(null),
    },
  });
  function Subject() {
    const state = useViewState();
    return (
      <>
        <ViewTools view={view} schema={[]} viewState={state} onSave={() => Promise.resolve(null)} />
        <QueryView
          container={container}
          view={view}
          onOpen={onOpen}
          onOpenWithRows={onOpenWithRows}
        />
      </>
    );
  }
  renderAt(
    <UndoProvider>
      <ApiClientOverrideProvider client={client}>
        <Subject />
      </ApiClientOverrideProvider>
      <StatusLine />
    </UndoProvider>,
    url,
  );
  return onOpen;
}

beforeEach(() => {
  signedIn();
});

describe('the smart list', () => {
  it('searches only loaded titles and clears search without changing server filters', async () => {
    const user = userEvent.setup();
    stubRun(
      results(
        [row(ROW_ONE, 'Water plants', '2026-08-10'), row(ROW_TWO, 'Read', '2026-08-10')],
        true,
      ),
    );
    renderQueryView(OVERDUE_VIEW, vi.fn(), '/?search=missing');
    expect(await screen.findByText('No loaded results match this title search.')).toBeVisible();
    expect(screen.getByText(/the first 2 were loaded/)).toBeVisible();
    expect(screen.queryByText('All matches are hidden for you.')).not.toBeInTheDocument();
    const notice = screen.getByText('No loaded results match this title search.').closest('div');
    await user.click(within(notice as HTMLElement).getByRole('button', { name: 'Clear search' }));
    expect(screen.getByRole('button', { name: 'Water plants' })).toBeVisible();
    expect(screen.getByRole('button', { name: 'Read' })).toBeVisible();
    // Row-schema reads are separate requests; the query itself must run once.
    expect(
      vi
        .mocked(fetch)
        .mock.calls.filter(([input]) =>
          (input instanceof URL
            ? input.href
            : typeof input === 'string'
              ? input
              : input.url
          ).includes('/query?view='),
        ),
    ).toHaveLength(1);
  });

  it('opens row actions through its context menu', async () => {
    const user = userEvent.setup();
    stubRun(results([row(ROW_ONE, 'Water plants', '2026-08-10')]));
    const onOpen = renderQueryView();
    const title = await screen.findByRole('button', { name: 'Water plants' });

    title.focus();
    fireEvent.contextMenu(title);
    await user.click(screen.getByRole('menuitem', { name: 'Open' }));
    expect(onOpen).toHaveBeenCalledWith(ROW_ONE);
    await vi.waitFor(() => {
      expect(title).toHaveFocus();
    });
  });

  it('offers hiding through row actions and recovery when every match is hidden', async () => {
    const user = userEvent.setup();
    const preference = hiddenItemsKey('test-subject', WORKSPACE);
    writeHiddenItems(preference, [ROW_TWO]);
    stubRun(results([row(ROW_ONE, 'Water plants', '2026-08-10')]));
    renderQueryView();
    await user.click(await screen.findByRole('button', { name: 'Actions for Water plants' }));
    await user.click(screen.getByRole('menuitem', { name: 'Hide for me' }));
    // The row fades for 150 ms before the hide lands.
    await screen.findByText('All matches are hidden for you.');
    expect(screen.queryByRole('button', { name: 'Water plants' })).not.toBeInTheDocument();
    expect(screen.getByText('All matches are hidden for you.')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Show these results' }));
    expect(screen.getByRole('button', { name: 'Water plants' })).toBeInTheDocument();
    expect(readHiddenItems(preference)).toEqual([ROW_TWO]);
  });

  it('hides a row with one Undo path: the shared history, not the notice', async () => {
    const user = userEvent.setup();
    const notices: Notice[] = [];
    const stop = onNotice((notice) => notices.push(notice));
    stubRun(results([row(ROW_ONE, 'Water plants', '2026-08-10')]));
    renderQueryView();
    await user.click(await screen.findByRole('button', { name: 'Actions for Water plants' }));
    await user.click(screen.getByRole('menuitem', { name: 'Hide for me' }));
    await screen.findByText('All matches are hidden for you.');
    stop();

    expect(notices.at(-1)?.action).toBeUndefined();
    expect(screen.getAllByRole('button', { name: 'Undo' })).toHaveLength(1);
    await user.click(screen.getByRole('button', { name: 'Undo' }));
    expect(await screen.findByRole('button', { name: 'Water plants' })).toBeInTheDocument();
  });

  it('shows how many loaded items a draft would match while suggesting filters', async () => {
    const user = userEvent.setup();
    stubRun(results([row(ROW_ONE, 'Water plants', '2026-08-10')]));
    renderQueryView();
    await user.click(await screen.findByRole('button', { name: 'Suggest filters from examples' }));
    await user.click(screen.getByRole('checkbox', { name: /Water plants as an example/ }));
    await user.click(screen.getByRole('button', { name: 'Suggest filters' }));
    expect(await screen.findByText(/of 1 loaded items would match/)).toBeInTheDocument();
  });

  it("edits a matched value in place when the row's own container declares the property", async () => {
    stubRun(results([row(ROW_ONE, 'Water plants', '2026-08-10')]), 200, { [TRACKER]: [DUE] });
    renderQueryView();

    expect(await screen.findByRole('button', { name: /Due for Water plants/ })).toBeVisible();
  });

  it("does not edit a row with the smart list's schema when its own container lacks the property", async () => {
    stubRun(results([row(ROW_ONE, 'Water plants', '2026-08-10')]), 200, { [TRACKER]: [] });
    renderQueryView(
      OVERDUE_VIEW,
      vi.fn(),
      '/',
      aContainer({
        itemId: SMART_LIST,
        schema: { properties: [DUE], declared: [DUE], inherit: true },
      }),
    );

    expect(await screen.findByText('2026-08-10')).toBeVisible();
    expect(screen.queryByRole('button', { name: /Due for Water plants/ })).not.toBeInTheDocument();
  });

  it('opens a row where it lives', async () => {
    stubRun(results([row(ROW_ONE, 'Water plants', '2026-08-10')]));
    const onOpen = renderQueryView();

    fireEvent.click(await screen.findByRole('button', { name: 'Water plants' }));

    expect(onOpen).toHaveBeenCalledWith(ROW_ONE);
  });

  it('opens record detail in the visible order after searching', async () => {
    stubRun(
      results([
        row(ROW_TWO, 'Email Sam', '2026-08-08'),
        row('cccccccc-cccc-4ccc-8ccc-cccccccccccc', 'Water plants', '2026-08-09'),
        row(ROW_ONE, 'Email Ada', '2026-08-10'),
      ]),
    );
    const openRecord = vi.fn();
    renderQueryView(OVERDUE_VIEW, vi.fn(), '/?search=Email', undefined, openRecord);

    fireEvent.click(await screen.findByRole('button', { name: 'Email Ada' }));

    expect(openRecord).toHaveBeenCalledWith(ROW_ONE, [ROW_TWO, ROW_ONE]);
  });

  it('says nothing matches today, rather than claiming the list is empty of items', async () => {
    stubRun(results([]));
    renderQueryView();

    expect(await screen.findByText('Nothing matches today')).toBeInTheDocument();
    expect(screen.getByText(/refills as items change/)).toBeInTheDocument();
  });

  it('says when the ceiling cut the list', async () => {
    stubRun(results([row(ROW_ONE, 'A', '2026-08-01'), row(ROW_TWO, 'B', '2026-08-02')], true));
    renderQueryView();

    expect(
      await screen.findByText(/More items match than this list carries: the first 2 were loaded\./),
    ).toBeInTheDocument();
  });

  it('reports a refusal in the server’s own terms and offers a retry', async () => {
    stubRun({ code: 'query.invalid_rules', detail: 'A stored filter no longer validates.' }, 422);
    renderQueryView();

    expect(
      await screen.findByText(/A stored filter no longer validates, so the query was not run/),
    ).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Try again' })).toBeInTheDocument();
  });

  it('tells a routing 404 apart from a refusal', async () => {
    stubRun(null, 404);
    renderQueryView();

    expect(await screen.findByText(/the server does not offer/)).toBeInTheDocument();
  });
});

describe('the smart list enrichments', () => {
  function patches(): { body: unknown }[] {
    return vi
      .mocked(fetch)
      .mock.calls.filter(([, init]) => init?.method === 'PATCH')
      .map(([, init]) => ({ body: JSON.parse(init?.body as string) as unknown }));
  }

  it('shows the rules as chips with a count, and saves edited rules with an Undo', async () => {
    const user = userEvent.setup();
    const setViews = vi.fn(() => Promise.resolve(null));
    stubRun(results([row(ROW_ONE, 'Water plants', '2026-08-10')]));
    renderQueryView(
      OVERDUE_VIEW,
      vi.fn(),
      '/',
      aContainer({
        itemId: SMART_LIST,
        setViews,
        views: { views: [OVERDUE_VIEW], defaultViewId: 'query' } as never,
      }),
    );
    expect(await screen.findByText('1 item')).toBeVisible();
    expect(screen.getByText('due is before today')).toBeVisible();

    await user.click(screen.getByRole('button', { name: 'Edit rules' }));
    expect(screen.getByText(/of 1 loaded items would match/)).toBeVisible();
    await user.click(screen.getByRole('button', { name: 'Save rules' }));
    expect(setViews).toHaveBeenCalledTimes(1);

    await user.click(await screen.findByRole('button', { name: 'Undo' }));
    expect(setViews).toHaveBeenCalledTimes(2);
  });

  it('counts an assigned-to-me rule for the signed-in person in the preview', async () => {
    const user = userEvent.setup();
    const mine = aView({
      id: 'query',
      kind: 'query',
      filters: [{ property: 'owner', operator: 'equals', value: 'me' }],
    });
    stubRun({
      ...(results([]) as object),
      results: [
        { ...(row(ROW_ONE, 'Water plants', '2026-08-10') as object), properties: { owner: ME } },
      ],
    });
    renderQueryView(mine);
    await user.click(await screen.findByRole('button', { name: 'Edit rules' }));
    expect(await screen.findByText('1 of 1 loaded items would match')).toBeVisible();
  });

  it('ticks a row done through one control, with an Undo', async () => {
    const user = userEvent.setup();
    const view = aView({
      id: 'query',
      kind: 'query',
      filters: [{ property: 'completion', operator: 'not-equals', value: 'true' }],
    });
    stubRun(results([row(ROW_ONE, 'Water plants', '2026-08-10')]), 200, {
      [TRACKER]: [DONE, DUE_DATE],
    });
    renderQueryView(view);
    const tick = await screen.findByRole('checkbox', { name: 'Mark Water plants done' });
    // The rule's own value box is not drawn a second time.
    expect(screen.getAllByRole('checkbox')).toHaveLength(1);
    await user.click(tick);
    await vi.waitFor(() => {
      expect(patches().at(-1)?.body).toMatchObject({ properties: { completion: true } });
    });
    expect(
      await screen.findByText(/Marked done Water plants; it may no longer match/),
    ).toBeVisible();
  });

  it('reschedules a row with a due date field, and offers it only then', async () => {
    const user = userEvent.setup();
    stubRun(
      results([row(ROW_ONE, 'Water plants', '2026-08-10'), row(ROW_TWO, 'Read', '2026-08-10')]),
      200,
      { [TRACKER]: [DONE, DUE_DATE] },
    );
    renderQueryView();
    await user.click(await screen.findByRole('button', { name: 'Reschedule Water plants' }));
    await user.click(screen.getByRole('menuitem', { name: 'Tomorrow' }));
    await vi.waitFor(() => {
      expect(patches()).toHaveLength(1);
    });
    expect(JSON.stringify(patches()[0]?.body)).toMatch(/\d{4}-\d{2}-\d{2}/);
    expect(await screen.findByText(/Rescheduled Water plants/)).toBeVisible();
  });

  it('does not offer rescheduling when the row has no due date field', async () => {
    stubRun(results([row(ROW_ONE, 'Water plants', '2026-08-10')]), 200, { [TRACKER]: [DONE] });
    renderQueryView();
    await screen.findByRole('checkbox', { name: 'Mark Water plants done' });
    expect(screen.queryByRole('button', { name: /Reschedule/ })).not.toBeInTheDocument();
  });

  it('lists hidden rows and shows one again', async () => {
    const user = userEvent.setup();
    writeHiddenItems(hiddenItemsKey('test-subject', WORKSPACE), [ROW_TWO]);
    stubRun(
      results([row(ROW_ONE, 'Water plants', '2026-08-10'), row(ROW_TWO, 'Read', '2026-08-10')]),
    );
    renderQueryView();
    await screen.findByRole('button', { name: 'Water plants' });
    expect(screen.queryByRole('button', { name: 'Read' })).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Show hidden items' }));
    await user.click(screen.getByRole('button', { name: /Show again/ }));
    expect(await screen.findByRole('button', { name: 'Read' })).toBeVisible();
  });

  it('has an undo entry the moment a row is hidden', async () => {
    const user = userEvent.setup();
    stubRun(
      results([row(ROW_ONE, 'Water plants', '2026-08-10'), row(ROW_TWO, 'Read', '2026-08-10')]),
    );
    renderQueryView();
    await user.click(await screen.findByRole('button', { name: 'Actions for Water plants' }));
    await user.click(screen.getByRole('menuitem', { name: 'Hide for me' }));
    expect(screen.queryByRole('button', { name: 'Water plants' })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Undo' })).toBeVisible();
  });
});
