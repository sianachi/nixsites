import { createNixClient, type PetRunResponse } from '@nix/api-client';
import { within } from '@testing-library/dom';
import userEvent from '@testing-library/user-event';
import { AuthOverrideProvider } from '@nix/web-platform/auth/auth-provider';
import type { ReactNode } from 'react';
import { PetCanvasReviewLayout, PetCanvasReviewPane } from '../panel/pet-canvas-review';
import { PetRunCard } from '../panel/pet-run-card';

export default { title: 'Nix/Companion/Pet jobs' };

const client = createNixClient({
  baseUrl: 'http://nix.invalid',
  tokens: {
    getAccessToken: () => Promise.resolve(null),
    refreshAccessToken: () => Promise.resolve(null),
  },
});

const run: PetRunResponse = {
  id: '49b80577-9ad4-46aa-ad2c-5988fda36abf',
  itemId: '4dffbc88-ea17-4299-96dc-8bac562dd9d0',
  workspaceId: '8d849a57-bd08-487d-af5b-e0f69ac836a4',
  brief: 'Review the design notes and write a short comment for the team.',
  sourceItemIds: [],
  abilities: ['comment.create'],
  workspaceScope: false,
  status: 'waiting_for_approval',
  revision: 3,
  question: null,
  proposals: [
    {
      id: '8eadd6a1-e91a-4be5-b3c4-a37d341b6d51',
      capability: 'comment.create',
      description: 'Post a comment on Design review',
      preview: { text: 'The revised flow is ready for review.' },
      status: 'pending',
    },
  ],
  results: [],
  createdAt: '2026-11-17T12:00:00Z',
  updatedAt: '2026-11-17T12:00:00Z',
};

export const WaitingForApproval = {
  render: (): ReactNode => (
    <div className="w-full max-w-xs p-3">
      <PetRunCard client={client} run={run} onUpdate={() => undefined} />
    </div>
  ),
  play: async ({ canvasElement }: { readonly canvasElement: HTMLElement }): Promise<void> => {
    const canvas = within(canvasElement);
    await canvas.findByRole('button', { name: 'Post comment' });
    await canvas.findByText(/The revised flow is ready for review/u);
  },
};

export const OtherProposalReviewFields = {
  render: (): ReactNode => (
    <div className="w-full max-w-lg p-3">
      <PetRunCard
        client={client}
        run={{
          ...run,
          proposals: [
            {
              id: '8eadd6a1-e91a-4be5-b3c4-a37d341b6d51',
              capability: 'nix.action',
              description: 'Review the proposed change',
              preview: {
                taskTitle: 'Prepare release',
                details: { ready: true, estimate: 0, missing: null, emptyText: '' },
                comment: 'First line\n\nThe entire proposed text is available here.\nLast line.',
              },
              status: 'pending',
            },
          ],
        }}
        onUpdate={() => undefined}
      />
    </div>
  ),
  play: async ({ canvasElement }: { readonly canvasElement: HTMLElement }): Promise<void> => {
    const canvas = within(canvasElement);
    await canvas.findByRole('textbox', { name: /task title/iu });
    const missing = canvas.getByRole('textbox', { name: 'Missing' });
    const emptyText = canvas.getByRole('textbox', { name: /empty text/iu });
    if (
      missing.getAttribute('placeholder') !== 'No value' ||
      emptyText.getAttribute('placeholder') !== 'Empty text'
    )
      throw new Error('Empty values must keep their distinct placeholders.');
    canvas.getByRole('button', { name: 'Approve request' });
  },
};

const unavailableDrawing: PetRunResponse = {
  ...run,
  brief: 'Update the release flow drawing.',
  abilities: ['canvas.edit'],
  proposals: [
    {
      id: '8eadd6a1-e91a-4be5-b3c4-a37d341b6d51',
      capability: 'canvas.edit',
      description: 'Edit canvas Release flow',
      preview: {},
      status: 'pending',
    },
  ],
};

function drawingFeedbackStory(): ReactNode {
  return (
    <div className="w-full max-w-lg p-3">
      <PetRunCard
        client={{ ...client, execute: () => new Promise(() => undefined) }}
        run={unavailableDrawing}
        onUpdate={() => undefined}
      />
    </div>
  );
}

export const DrawingRefreshPending = {
  render: drawingFeedbackStory,
  play: async ({ canvasElement }: { readonly canvasElement: HTMLElement }): Promise<void> => {
    const canvas = within(canvasElement);
    await userEvent.click(canvas.getByRole('button', { name: 'Refresh draft' }));
    await canvas.findByRole('button', { name: 'Refreshing draft…' });
    canvas.getByRole('button', { name: 'Decline request' });
  },
};

export const DrawingDeclinePending = {
  render: drawingFeedbackStory,
  play: async ({ canvasElement }: { readonly canvasElement: HTMLElement }): Promise<void> => {
    const canvas = within(canvasElement);
    await userEvent.click(canvas.getByRole('button', { name: 'Decline request' }));
    await canvas.findByRole('button', { name: 'Declining request…' });
    canvas.getByRole('button', { name: 'Refresh draft' });
  },
};

const outdatedShape = { id: 'outdated', type: 'rectangle', version: 1, versionNonce: 1 };

export const DrawingNeedsRefresh = {
  render: (): ReactNode => (
    <AuthOverrideProvider
      value={{
        mode: 'local',
        setupRequired: false,
        isConfigured: true,
        accountUrl: null,
        signIn: () => Promise.resolve(),
        signOut: () => Promise.resolve(),
        getAccessToken: () => Promise.resolve(null),
        handleSessionRefusal: () => undefined,
      }}
    >
      <PetCanvasReviewLayout>
        {() => (
          <div className="flex h-96 w-full gap-3 p-3">
            <div className="w-64 shrink-0">
              <PetRunCard
                client={client}
                run={{
                  ...run,
                  brief: 'Remove the outdated shape from the flowchart.',
                  proposals: [
                    {
                      id: '8eadd6a1-e91a-4be5-b3c4-a37d341b6d51',
                      capability: 'canvas.edit',
                      description: 'Edit canvas Release flow',
                      preview: {
                        kind: 'canvas',
                        itemId: run.itemId,
                        preview: {
                          revision: { docId: '66e6d2d7-de82-457d-bc6c-ba636f827096', headSeq: '4' },
                          changes: [
                            {
                              before: outdatedShape,
                              after: { ...outdatedShape, isDeleted: true, version: 2 },
                            },
                          ],
                        },
                      },
                      status: 'stale',
                    },
                  ],
                }}
                onUpdate={() => undefined}
              />
            </div>
            <PetCanvasReviewPane className="flex-1" />
          </div>
        )}
      </PetCanvasReviewLayout>
    </AuthOverrideProvider>
  ),
  play: async ({ canvasElement }: { readonly canvasElement: HTMLElement }): Promise<void> => {
    const canvas = within(canvasElement);
    await userEvent.click(await canvas.findByRole('button', { name: 'Review drawing' }));
    const review = within(await canvas.findByRole('region', { name: 'Drawing review' }));
    review.getByText('The canvas changed. Refresh the draft to review it again.');
    review.getByRole('button', { name: 'Refresh draft' });
    if (review.queryByRole('button', { name: 'Apply drawing' }) !== null) {
      throw new Error('The stale drawing could still be approved.');
    }
  },
};
