import { createNixClient } from '@nix/api-client';
import { Button } from '@nix/ui';
import { ApiClientOverrideProvider } from '@nix/web-platform/api/api-client-provider';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { expect, it, vi } from 'vitest';
import { requestUrl } from '@nix/web-foundation/testing/request-url';
import { usePetDialogJobs } from '../../panel/pet-runs-section';

const workspaceId = '8d849a57-bd08-487d-af5b-e0f69ac836a4';
const petId = '77fa1d13-ce45-47d4-bd7c-51a4dd47e4ab';
const planRoute = `/api/v1/workspaces/${workspaceId}/pet-plans`;
const brief = 'Rename the brief and add the launch checklist.';

function setup({
  refuse = false,
  adoptionRoot = null,
  currentItemId = null,
  readOnly = false,
  adoptionReadOnly = false,
  planAnchorItemId,
  runStatus = 'waiting_for_input',
}: {
  readonly refuse?: boolean;
  readonly adoptionRoot?: string | null;
  readonly currentItemId?: string | null;
  readonly readOnly?: boolean;
  readonly adoptionReadOnly?: boolean;
  readonly planAnchorItemId?: string | null;
  readonly runStatus?: string;
} = {}) {
  const calls: { readonly path: string; readonly body: unknown }[] = [];
  const onStarted = vi.fn();
  const focusComposer = vi.fn();
  const client = createNixClient({
    baseUrl: 'http://nix.invalid',
    tokens: {
      getAccessToken: () => Promise.resolve(null),
      refreshAccessToken: () => Promise.resolve(null),
    },
    fetch: async (input, init) => {
      const path = new URL(requestUrl(input)).pathname;
      if (init?.method === 'POST') {
        const body: unknown =
          typeof init.body === 'string' ? await new Response(init.body).json() : undefined;
        calls.push({ path, body });
        if (refuse)
          return Response.json(
            { code: 'pet_plans.invalid', title: 'Plan could not start' },
            { status: 422, headers: { 'Content-Type': 'application/problem+json' } },
          );
        return Response.json({
          id: '49b80577-9ad4-46aa-ad2c-5988fda36abf',
          workspaceId,
          anchorItemId: null,
          petId,
          brief,
          sourceScope: { kind: 'workspace' },
          status: runStatus,
          revision: 1,
          question: null,
          plan: null,
          results: [],
          afterMessageId: 'confirmed-message',
          createdAt: '2026-11-25T12:00:00Z',
          updatedAt: '2026-11-25T12:00:00Z',
        });
      }
      return Response.json({ enabled: true, abilities: [], runs: [] });
    },
  });

  function Conversation() {
    const input = {
      workspaceId,
      petId,
      itemId: currentItemId,
      readOnly,
      ...(planAnchorItemId === undefined ? {} : { planAnchorItemId }),
    };
    const jobs = usePetDialogJobs(input);
    const message = {
      text: brief,
      afterMessageId: 'confirmed-message',
      onStarted,
      focusComposer,
    };
    return (
      <>
        <Button disabled={!jobs.ready} onClick={() => jobs.submit(message, true)}>
          Prepare plan
        </Button>
        <Button
          disabled={!jobs.ready}
          onClick={() =>
            jobs.adoptTools?.({
              conversationId: 'stored-conversation',
              turnId: '7d849a57-bd08-487d-af5b-e0f69ac836a4',
              toolIds: ['stored-first', 'stored-second'],
              sourceScope: { kind: 'workspace' },
              brief,
              rootItemId: adoptionRoot,
              readOnly: adoptionReadOnly,
            })
          }
        >
          Review stored batch
        </Button>
        <Button onClick={() => jobs.startFresh?.()}>New conversation</Button>
        {jobs.panel(message)}
        {jobs.timeline.map((entry) => (
          <div key={entry.id}>{entry.content}</div>
        ))}
      </>
    );
  }

  render(
    <ApiClientOverrideProvider client={client}>
      <Conversation />
    </ApiClientOverrideProvider>,
  );
  return { calls, onStarted, focusComposer, user: userEvent.setup() };
}

it('never starts a plan from the message itself: with plans on, every message is chat', async () => {
  const { calls, onStarted, user } = setup();
  await waitFor(() => expect(screen.getByRole('button', { name: 'Prepare plan' })).toBeEnabled());
  await user.click(screen.getByRole('button', { name: 'Prepare plan' }));

  expect(calls).toHaveLength(0);
  expect(onStarted).not.toHaveBeenCalled();
  expect(screen.queryByRole('combobox', { name: 'Context for the next plan' })).toBeNull();
});

it.each([null, '5d849a57-bd08-487d-af5b-e0f69ac836a4'])(
  'anchors adoption to the stored turn root %s instead of the current pane',
  async (adoptionRoot) => {
    const { calls, user } = setup({
      adoptionRoot,
      currentItemId: '6d849a57-bd08-487d-af5b-e0f69ac836a4',
    });
    const action = screen.getByRole('button', { name: 'Review stored batch' });
    await waitFor(() => {
      expect(action).toBeEnabled();
    });
    await user.click(action);
    await waitFor(() => {
      expect(calls).toHaveLength(1);
    });
    expect(calls[0]?.body).toMatchObject({
      anchorItemId: adoptionRoot,
      chatSource: {
        conversationId: 'stored-conversation',
        turnId: '7d849a57-bd08-487d-af5b-e0f69ac836a4',
        toolCallIds: ['stored-first', 'stored-second'],
      },
    });
  },
);

it.each([false, true])(
  'keeps a read-only note adoption limited to its stored read-only scope: %s',
  async (adoptionReadOnly) => {
    const { calls, user } = setup({
      readOnly: true,
      adoptionReadOnly,
      adoptionRoot: '5d849a57-bd08-487d-af5b-e0f69ac836a4',
    });
    const action = screen.getByRole('button', { name: 'Review stored batch' });
    await waitFor(() => {
      expect(action).toBeEnabled();
    });
    await user.click(action);
    if (adoptionReadOnly)
      await waitFor(() => {
        expect(calls).toHaveLength(1);
      });
    else expect(calls).toHaveLength(0);
  },
);

it('keeps a workspace plan visible with a null anchor while another pane item remains selected', async () => {
  const { calls, user } = setup({
    adoptionRoot: null,
    currentItemId: '6d849a57-bd08-487d-af5b-e0f69ac836a4',
    planAnchorItemId: null,
  });
  const action = screen.getByRole('button', { name: 'Review stored batch' });
  await waitFor(() => {
    expect(action).toBeEnabled();
  });
  await user.click(action);
  await waitFor(() => {
    expect(calls).toHaveLength(1);
  });
  expect(calls[0]?.body).toMatchObject({ anchorItemId: null, sourceScope: { kind: 'workspace' } });
  expect(await screen.findByRole('region', { name: 'Companion plan' })).toBeVisible();
});

it('says so and offers a retry when the plan for a chat turn is refused', async () => {
  const { calls, user } = setup({ refuse: true });
  const action = screen.getByRole('button', { name: 'Review stored batch' });
  await waitFor(() => {
    expect(action).toBeEnabled();
  });
  await user.click(action);

  expect(await screen.findByRole('alert')).toHaveTextContent('Plan could not start');
  expect(calls[0]?.path).toBe(planRoute);
  expect(screen.getByRole('button', { name: 'Retry plan review' })).toBeVisible();
});

it.each([
  ['cancelled', false],
  ['waiting_for_input', true],
])(
  'a new conversation clears finished work and keeps what still waits: %s',
  async (runStatus, kept) => {
    localStorage.clear();
    const { user } = setup({ runStatus });
    const action = screen.getByRole('button', { name: 'Review stored batch' });
    await waitFor(() => {
      expect(action).toBeEnabled();
    });
    await user.click(action);
    expect(await screen.findByRole('region', { name: 'Companion plan' })).toBeVisible();

    await user.click(screen.getByRole('button', { name: 'New conversation' }));
    await waitFor(() => {
      expect(screen.queryAllByRole('region', { name: 'Companion plan' })).toHaveLength(
        kept ? 1 : 0,
      );
    });
  },
);
