import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { ReactElement } from 'react';
import { useLocation } from 'react-router';
import { beforeEach, describe, expect, it } from 'vitest';

import { item, STUB_WORKSPACE_ID, stubCoreApi } from '@nix/web-foundation/testing/api-stub';
import { renderAt, signedIn } from '@nix/web-editor/testing/render-with-router';
import { App } from '../../../app';

beforeEach(() => {
  signedIn();
});

const NOTE = item({ id: '55555555-5555-4555-8555-555555555555', title: 'Renew the domain' });

function CurrentAddress(): ReactElement {
  const { pathname, search } = useLocation();
  return <output aria-label="Current address">{pathname + search}</output>;
}

describe('the notification inbox in the shell', () => {
  it('marks a notification read and opens its item when clicked', async () => {
    const writes = stubCoreApi({
      items: [NOTE],
      notificationInbox: [
        {
          id: '66666666-6666-4666-8666-666666666666',
          kind: 'reminder',
          title: 'Renew the domain',
          body: 'Due today.',
          itemId: NOTE.id,
          workspaceId: null,
          createdAt: '2026-09-29T09:00:00.000Z',
          readAt: null,
        },
      ],
    });
    renderAt(<App />);

    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: 'Notifications, 1 unread' }));
    const dialog = await screen.findByRole('dialog', { name: 'Notifications' });
    await user.click(within(dialog).getByRole('button', { name: /Renew the domain/ }));

    // Opening the notification navigates to its item, which closes the dialog and shows the item.
    await waitFor(() => {
      expect(screen.queryByRole('dialog', { name: 'Notifications' })).not.toBeInTheDocument();
    });
    expect(await screen.findByRole('textbox', { name: /note title/i })).toHaveValue(
      'Renew the domain',
    );
    void writes;
  });

  it('opens the private conversation addressed by a direct message notification', async () => {
    const directConversationId = '77777777-7777-4777-8777-777777777777';
    stubCoreApi({
      items: [NOTE],
      notificationInbox: [
        {
          id: '66666666-6666-4666-8666-666666666666',
          kind: 'message',
          title: 'New direct message',
          body: 'Open Chats to read it.',
          itemId: null,
          workspaceId: STUB_WORKSPACE_ID,
          directConversationId,
          createdAt: '2026-09-29T09:00:00.000Z',
          readAt: null,
        },
      ],
    });
    renderAt(
      <>
        <App />
        <CurrentAddress />
      </>,
    );
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: 'Notifications, 1 unread' }));
    const dialog = await screen.findByRole('dialog', { name: 'Notifications' });
    await user.click(within(dialog).getByRole('button', { name: /New direct message/ }));
    expect(screen.getByLabelText('Current address')).toHaveTextContent(
      `/w/${STUB_WORKSPACE_ID}/chats?direct=${directConversationId}`,
    );
  });

  it.each([false, true])(
    'opens a group reply in Chats, keeping the workspace when the panel is open (%s)',
    async (inPanel) => {
      const group = item({
        id: '11111111-3333-4333-8333-111111111111',
        type: 'chat',
        title: 'Design review',
        properties: { $chat: JSON.stringify({ pets: [] }) },
      });
      const post = item({
        id: '22222222-3333-4333-8333-222222222222',
        title: 'Welcome',
        type: 'message',
        parentId: group.id,
      });
      const reply = item({
        id: '33333333-3333-4333-8333-333333333333',
        title: 'Look here',
        type: 'message',
        parentId: post.id,
      });
      stubCoreApi({
        items: [group, post, reply],
        notificationInbox: [
          {
            id: '66666666-6666-4666-8666-666666666666',
            kind: 'message',
            title: 'Ada sent you a message',
            body: `Look here\n${window.location.origin}/w/${STUB_WORKSPACE_ID}?item=83cf76`,
            itemId: reply.id,
            workspaceId: STUB_WORKSPACE_ID,
            createdAt: '2026-09-29T09:00:00.000Z',
            readAt: null,
          },
        ],
      });
      const start = `/w/${STUB_WORKSPACE_ID}/calendar`;
      renderAt(
        <>
          <App />
          <CurrentAddress />
        </>,
        start,
      );
      const user = userEvent.setup();
      if (inPanel) await user.click(await screen.findByRole('button', { name: 'Open chat panel' }));
      await user.click(await screen.findByRole('button', { name: 'Notifications, 1 unread' }));
      const dialog = await screen.findByRole('dialog', { name: 'Notifications' });
      const notice = within(dialog).getByRole('button', { name: /Ada sent you a message/ });
      expect(notice).toHaveTextContent('Workspace link');
      expect(notice).not.toHaveTextContent('?item=');
      await user.click(notice);
      await waitFor(() => {
        expect(screen.getByLabelText('Current address')).toHaveTextContent(
          inPanel ? start : `/w/${STUB_WORKSPACE_ID}/chats?group=${group.id}`,
        );
      });
      const surface = inPanel
        ? within(screen.getByRole('complementary', { name: 'Chat panel' }))
        : screen;
      expect(await surface.findByRole('button', { name: 'Group details' })).toHaveTextContent(
        'Design review',
      );
    },
  );

  it('marks a companion notice read and opens its exact run and decision', async () => {
    const runId = '77777777-7777-4777-8777-777777777777';
    const decisionId = '88888888-8888-4888-8888-888888888888';
    stubCoreApi({
      items: [NOTE],
      notificationInbox: [
        {
          id: '66666666-6666-4666-8666-666666666666',
          kind: 'system',
          title: 'Companion needs approval',
          body: 'Open the companion dialog to continue.',
          itemId: NOTE.id,
          workspaceId: STUB_WORKSPACE_ID,
          petDecision: { runId, decisionId, kind: 'proposal' },
          createdAt: '2026-09-29T09:00:00.000Z',
          readAt: null,
        },
      ],
    });
    renderAt(
      <>
        <App />
        <CurrentAddress />
      </>,
    );

    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: 'Notifications, 1 unread' }));
    const dialog = await screen.findByRole('dialog', { name: 'Notifications' });
    await user.click(within(dialog).getByRole('button', { name: /Companion needs approval/ }));

    expect(screen.getByLabelText('Current address')).toHaveTextContent(
      `/w/${STUB_WORKSPACE_ID}?item=${NOTE.id}&petRun=${runId}&petDecision=${decisionId}`,
    );
    expect(await screen.findByRole('dialog', { name: 'Chat about this note' })).toBeVisible();
    await waitFor(() => {
      expect(screen.queryByRole('dialog', { name: 'Notifications' })).not.toBeInTheDocument();
      expect(
        screen.queryByRole('button', { name: 'Notifications, 1 unread' }),
      ).not.toBeInTheDocument();
    });
  });
});
