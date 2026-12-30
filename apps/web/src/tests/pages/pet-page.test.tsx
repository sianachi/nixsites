import { act, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Outlet, Route, Routes, useLocation } from 'react-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { PetConversationPane, PetPage } from '../../pages/pet-page';
import { GroupChatPage } from '../../pages/group-chat-page';
// Load the lazy page body before the first interaction test starts its DOM wait.
import '@nix/web-pets/pets/conversation/conversation';
import { chatTabId, useTabStore } from '@nix/web-foundation/lib/tab-store';
import { stubViewport } from '@nix/web-foundation/testing/stub-viewport';
import { clearPetDrafts } from '@nix/web-foundation/lib/pet-drafts';
import type { PetProfile } from '@nix/api-client';

const WORKSPACE = '33333333-3333-4333-8333-333333333333';
const ROOT = '66666666-6666-4666-8666-666666666666';
const petSettings = vi.hoisted((): { provider: PetProfile['provider']; enabled: boolean } => ({
  provider: 'anthropic',
  enabled: true,
}));
const mock = vi.hoisted(() => ({ query: vi.fn(), execute: vi.fn(), send: vi.fn(), hook: vi.fn() }));
vi.mock('@nix/web-platform/api/api-client-provider', () => ({
  useApiClient: () => mock,
  useOptionalApiClient: () => null,
}));
vi.mock('@nix/web-workspaces/workspaces/workspace-context', () => ({
  useWorkspace: () => ({ workspaceId: WORKSPACE }),
}));
vi.mock('@nix/web-platform/api/use-pet-settings', () => ({
  usePetSettings: () => ({
    saved: {
      settings: {
        get enabled() {
          return petSettings.enabled;
        },
        activePetId: '44444444-4444-4444-8444-444444444444',
        profiles: [
          {
            id: '44444444-4444-4444-8444-444444444444',
            name: 'Pip',
            appearance: 'cat',
            instructions: '',
            applyWithoutAsking: false,
            get provider() {
              return petSettings.provider;
            },
          },
          { id: '55555555-5555-4555-8555-555555555555', name: 'Moss', provider: 'anthropic' },
        ],
      },
    },
  }),
}));
vi.mock('@nix/web-pets/pets/use-pet-runtime', () => ({
  usePetRuntime: (...args: unknown[]) => {
    mock.hook(...args);
    return {
      runtime: { status: 'connected', state: 'idle', messages: [], tools: [], lockedRead: false },
      models: [],
      busy: false,
      sending: '',
      error: '',
      errorKind: null,
      send: mock.send,
      setRuntime: vi.fn(),
      regenerateRequestId: vi.fn(),
      interrupt: vi.fn(),
      reset: vi.fn(),
      reload: vi.fn(),
      retryWatch: vi.fn(),
    };
  },
}));

function renderNote(root = ROOT) {
  return render(
    <MemoryRouter initialEntries={[`/w/${WORKSPACE}/pet?root=${root}`]}>
      <PetPage />
    </MemoryRouter>,
  );
}

function Where() {
  return <p>{`editor${useLocation().search}`}</p>;
}

function CreationState() {
  return (
    <output aria-label="Creation request state">
      {useLocation().state === null ? 'consumed' : 'pending'}
    </output>
  );
}

describe('note chat page', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    clearPetDrafts();
    // The page is where the conversation lives when tabs are not drawn.
    stubViewport(false);
    useTabStore.setState({ workspaceId: WORKSPACE, byPane: {} });
    petSettings.provider = 'anthropic';
    petSettings.enabled = true;
    localStorage.clear();
    sessionStorage.clear();
    mock.send.mockResolvedValue(true);
    mock.execute.mockImplementation(() => Promise.resolve({ history: [] }));
    mock.query.mockImplementation((endpoint: { operation: string }) =>
      Promise.resolve(
        endpoint.operation.startsWith('skills.')
          ? []
          : endpoint.operation === 'locks.get'
            ? { locked: false, unlockedUntil: null }
            : { id: ROOT, workspaceId: WORKSPACE, title: 'Nix documentation', type: 'note' },
      ),
    );
  });

  it('picks companions by picture and name, then creates one chat item at the top level and opens it', async () => {
    const user = userEvent.setup();
    const thread = '77777777-7777-4777-8777-777777777777';
    mock.execute.mockImplementation((endpoint: { operation: string }) => {
      if (endpoint.operation === 'items.createGroupChat') return Promise.resolve({ id: ROOT });
      if (endpoint.operation === 'messages.post') return Promise.resolve({ id: thread });
      return Promise.resolve({ history: [] });
    });
    render(
      <MemoryRouter initialEntries={[`/w/${WORKSPACE}/pet`]}>
        <Routes>
          <Route
            path="/w/:workspaceId"
            element={<Outlet context={{ tree: { items: [] }, close: vi.fn() }} />}
          >
            <Route path="pet" element={<PetPage />} />
            <Route path="pet/group/new" element={<GroupChatPage />} />
            <Route index element={<Where />} />
          </Route>
        </Routes>
      </MemoryRouter>,
    );
    await user.click(await screen.findByRole('link', { name: 'New group chat' }));
    const start = screen.getByRole('button', { name: 'Start group chat' });
    expect(start).toBeDisabled();
    expect(screen.queryByRole('textbox', { name: 'First message' })).toBeNull();
    // One picture per companion beside its name.
    const moss = screen.getByRole('checkbox', { name: 'Moss' });
    expect(moss.closest('label')?.querySelector('[role="img"], canvas, img, svg')).not.toBeNull();
    moss.focus();
    await user.keyboard(' ');
    expect(moss).toBeChecked();
    expect(screen.getByText('1 selected')).toBeInTheDocument();
    await user.click(screen.getByText('Moss'));
    expect(moss).not.toBeChecked();
    await user.click(moss);
    await user.click(screen.getByRole('checkbox', { name: 'Pip' }));
    await user.click(start);
    // No wrapper note and no first message: the chat is one item, and the page opens it.
    expect(await screen.findByText(`editor?item=${ROOT}`)).toBeTruthy();
    const operations = mock.execute.mock.calls
      .map(([endpoint]) => (endpoint as { operation: string }).operation)
      .filter((operation) => operation !== 'pets.runtime');
    expect(operations).toEqual(['items.createGroupChat']);
    expect(
      mock.execute.mock.calls.find(
        ([endpoint]) => (endpoint as { operation: string }).operation === 'items.createGroupChat',
      )?.[0],
    ).toMatchObject({
      method: 'POST',
      path: `/api/v1/workspaces/${WORKSPACE}/group-chats`,
      body: { parentId: null, title: 'Group chat' },
    });
  });

  function renderNewGroup(): void {
    render(
      <MemoryRouter initialEntries={[`/w/${WORKSPACE}/pet/group/new?from=chats`]}>
        <Routes>
          <Route
            path="/w/:workspaceId"
            element={<Outlet context={{ tree: { items: [] }, close: vi.fn() }} />}
          >
            <Route path="pet/group/new" element={<GroupChatPage />} />
            <Route path="chats" element={<Where />} />
          </Route>
        </Routes>
      </MemoryRouter>,
    );
  }

  it.each([false, true])(
    'creates with people, including when AI is off (enabled = %s)',
    async (enabled) => {
      petSettings.enabled = enabled;
      const user = userEvent.setup();
      const eli = '11111111-1111-4111-8111-111111111111';
      const maya = '22222222-2222-4222-8222-222222222222';
      const members = [
        { kind: 'user', displayName: 'Ada Admin', principalId: ROOT },
        { kind: 'user', displayName: 'Eli Editor', principalId: eli },
        { kind: 'user', displayName: 'Maya Chen', principalId: maya },
        { kind: 'group', displayName: 'Everyone', principalId: WORKSPACE },
      ];
      mock.query.mockImplementation((endpoint: { operation: string; query?: { query: string } }) =>
        Promise.resolve(
          endpoint.operation === 'workspaces.principals.list.page'
            ? {
                items: members.filter((member) =>
                  member.displayName.includes(endpoint.query?.query ?? ''),
                ),
              }
            : { id: ROOT },
        ),
      );
      mock.execute.mockResolvedValue({ id: ROOT });
      renderNewGroup();
      const start = screen.getByRole('button', { name: 'Start group chat' });
      expect(start).toBeDisabled();
      const eliChoice = await screen.findByRole('checkbox', { name: 'Eli Editor' });
      expect(screen.queryByRole('checkbox', { name: 'Ada Admin' })).toBeNull();
      expect(screen.queryByRole('checkbox', { name: 'Everyone' })).toBeNull();
      await user.click(eliChoice);
      expect(start).toBeEnabled();
      const search = screen.getByRole('searchbox', { name: 'Find a workspace member' });
      await user.type(search, 'Maya{Enter}');
      expect(mock.execute).not.toHaveBeenCalled();
      expect(screen.getByRole('checkbox', { name: 'Eli Editor' })).toBeChecked();
      await user.click(await screen.findByRole('checkbox', { name: 'Maya Chen' }));
      if (enabled) {
        await user.click(screen.getByRole('checkbox', { name: 'Moss' }));
        expect(screen.getByRole('button', { name: /Skills/ })).toBeEnabled();
      } else {
        expect(screen.queryByRole('checkbox', { name: 'Moss' })).toBeNull();
        expect(screen.queryByRole('button', { name: /Skills/ })).toBeNull();
      }
      await user.click(start);
      expect(await screen.findByText(`editor?group=${ROOT}`)).toBeVisible();
      expect(mock.execute.mock.calls[0]?.[0]).toMatchObject({
        operation: 'items.createGroupChat',
        body: {
          personIds: [eli, maya],
          petIds: enabled ? ['55555555-5555-4555-8555-555555555555'] : [],
        },
      });
    },
  );

  it('opens the newly created group in Chats when that is where creation started', async () => {
    const user = userEvent.setup();
    mock.execute.mockResolvedValue({ id: ROOT });
    renderNewGroup();
    expect(await screen.findByRole('dialog', { name: 'New group chat' })).toBeVisible();
    expect(screen.getByText('Only you and the people you add can read this chat.')).toBeVisible();
    expect(screen.queryByRole('link', { name: 'Back to chats' })).toBeNull();
    expect(screen.queryByRole('searchbox', { name: 'Find a location' })).toBeNull();
    await user.click(screen.getByRole('button', { name: /Save in/ }));
    const search = await screen.findByRole('searchbox', { name: 'Find a location' });
    expect(search).toBeVisible();
    await user.click(await screen.findByRole('checkbox', { name: 'Moss' }));
    await user.type(search, 'QA{Enter}');
    expect(screen.getByRole('dialog', { name: 'New group chat' })).toBeVisible();
    await user.click(screen.getByRole('button', { name: 'Start group chat' }));
    expect(await screen.findByText(`editor?group=${ROOT}`)).toBeInTheDocument();
  });

  it('retries the chosen skills on the new chat without creating a second chat', async () => {
    const user = userEvent.setup();
    const skill = (id: string, name: string): object => ({
      id,
      name,
      description: name,
      scope: 'workspace',
      fileCount: 0,
      createdAt: '2026-11-30T10:00:00Z',
    });
    mock.query.mockImplementation((endpoint: { operation: string }) =>
      Promise.resolve(
        endpoint.operation === 'skills.list'
          ? [skill('s1', 'house-style')]
          : endpoint.operation === 'skills.enabled'
            ? [skill('s0', 'earlier')]
            : endpoint.operation.startsWith('skills.')
              ? []
              : { id: ROOT, workspaceId: WORKSPACE, title: 'Destination', type: 'note' },
      ),
    );
    const saveSkills = vi
      .fn<() => Promise<unknown[]>>()
      .mockRejectedValueOnce(new Error('Offline'))
      .mockResolvedValue([]);
    mock.execute.mockImplementation((endpoint: { operation: string }) =>
      endpoint.operation === 'skills.setEnabled' ? saveSkills() : Promise.resolve({ id: ROOT }),
    );
    render(
      <MemoryRouter initialEntries={[`/w/${WORKSPACE}/pet/group/new`]}>
        <Routes>
          <Route
            path="/w/:workspaceId"
            element={<Outlet context={{ tree: { items: [] }, close: vi.fn() }} />}
          >
            <Route path="pet/group/new" element={<GroupChatPage />} />
            <Route index element={<Where />} />
          </Route>
        </Routes>
      </MemoryRouter>,
    );
    await user.click(await screen.findByRole('checkbox', { name: 'Moss' }));
    await user.click(screen.getByRole('button', { name: /Skills/ }));
    await user.click(await screen.findByRole('checkbox', { name: 'house-style' }));
    await user.click(screen.getByRole('button', { name: 'Start group chat' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('The chat was created');
    expect(screen.getByRole('textbox', { name: 'Chat name' })).toBeDisabled();
    expect(screen.getByRole('checkbox', { name: 'Moss' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Open chat' })).toBeEnabled();
    await user.click(screen.getByRole('button', { name: 'Retry skills' }));
    await screen.findByText(`editor?item=${ROOT}`);
    const calls = mock.execute.mock.calls.filter(
      ([endpoint]) => (endpoint as { operation: string }).operation !== 'pets.runtime',
    );
    expect(calls.map(([endpoint]) => (endpoint as { operation: string }).operation)).toEqual([
      'items.createGroupChat',
      'skills.setEnabled',
      'skills.setEnabled',
    ]);
    for (const [endpoint] of calls.slice(1)) {
      expect(endpoint).toMatchObject({
        path: `/api/v1/items/${ROOT}/skills`,
        body: { skillIds: ['s1'] },
      });
    }
  });

  it('sends the structured creation request once with workspace access and its destination', async () => {
    render(
      <MemoryRouter
        initialEntries={[
          {
            pathname: `/w/${WORKSPACE}/pet`,
            state: {
              structuredRequest: {
                id: '55555555-5555-4555-8555-555555555555',
                parentId: ROOT,
                prompt: 'A BMI calculator',
                initialTitle: 'Health calculator',
              },
            },
          },
        ]}
      >
        <PetPage />
      </MemoryRouter>,
    );

    await waitFor(() => {
      expect(mock.send).toHaveBeenCalledTimes(1);
      const sent: unknown = mock.send.mock.calls[0]?.[0];
      expect(sent).toHaveProperty('workspaceAccess', true);
      expect(sent).toHaveProperty('text', expect.stringContaining(`?item=${ROOT}`));
      expect(sent).toHaveProperty('text', expect.stringContaining('A BMI calculator'));
      expect(sent).toHaveProperty('text', expect.stringContaining('Name it "Health calculator".'));
    });
  });

  it('retains a refused structured request without automatically attempting it again', async () => {
    mock.send.mockResolvedValueOnce(false).mockResolvedValue(true);
    const user = userEvent.setup();
    render(
      <MemoryRouter
        initialEntries={[
          {
            pathname: `/w/${WORKSPACE}/pet`,
            state: {
              structuredRequest: {
                id: '55555555-5555-4555-8555-555555555555',
                parentId: ROOT,
                prompt: 'A BMI calculator',
              },
            },
          },
        ]}
      >
        <PetPage />
        <CreationState />
      </MemoryRouter>,
    );
    await waitFor(() => {
      expect(mock.send).toHaveBeenCalledTimes(1);
    });
    await act(() => Promise.resolve());
    await act(() => Promise.resolve());
    expect(screen.getByRole('status', { name: 'Creation request state' })).toHaveTextContent(
      'pending',
    );
    expect(mock.send).toHaveBeenCalledTimes(1);
    const draft = screen.getByRole('textbox', { name: 'Message Pip' });
    await user.type(draft, 'Keep this newer draft.');
    await user.click(screen.getByRole('button', { name: 'Retry creation request' }));
    await waitFor(() => {
      expect(screen.getByRole('status', { name: 'Creation request state' })).toHaveTextContent(
        'consumed',
      );
    });
    expect(draft).toHaveValue('Keep this newer draft.');
    expect(mock.send).toHaveBeenCalledTimes(2);
    expect(mock.send).toHaveBeenLastCalledWith(
      expect.objectContaining({ requestId: '55555555-5555-4555-8555-555555555555' }),
    );
  });

  it('defaults to read-only retrieval for the note and lets the user require approved edits', async () => {
    const user = userEvent.setup();
    renderNote();
    const access = await screen.findByRole('button', { name: 'Note access: Read only' });
    expect(mock.hook).toHaveBeenLastCalledWith(
      WORKSPACE,
      '44444444-4444-4444-8444-444444444444',
      true,
      ROOT,
    );
    // A read-only note chat offers neither the workspace nor applying changes.
    await user.click(screen.getByRole('button', { name: 'Add to message' }));
    expect(screen.queryByRole('menuitem', { name: 'Use workspace' })).toBeNull();
    expect(screen.queryByRole('menuitemcheckbox', { name: 'Apply without asking' })).toBeNull();
    await user.keyboard('{Escape}');
    expect(access).toHaveAccessibleDescription(/Search and results can be partial/);
    await user.type(
      screen.getByRole('textbox', { name: 'Message Pip' }),
      'Explain this documentation',
    );
    await user.click(screen.getByRole('button', { name: 'Send' }));
    expect(mock.send).toHaveBeenLastCalledWith(
      expect.objectContaining({ itemId: ROOT, readOnly: true, workspaceAccess: true }),
    );
    expect(mock.send.mock.calls.at(-1)?.[0]).not.toHaveProperty('workspaceMap');
    await user.click(access);
    await user.click(screen.getByRole('menuitemradio', { name: 'Approved edits' }));
    expect(screen.getByRole('button', { name: 'Note access: Can edit' })).toBeVisible();
    // An editable note offers the same Apply without asking switch as the workspace chat.
    await user.click(screen.getByRole('button', { name: 'Add to message' }));
    expect(screen.getByRole('menuitemcheckbox', { name: 'Apply without asking' })).toBeVisible();
    await user.keyboard('{Escape}');
    await user.type(screen.getByRole('textbox', { name: 'Message Pip' }), 'Append a summary');
    await user.click(screen.getByRole('button', { name: 'Send' }));
    expect(mock.send).toHaveBeenLastCalledWith(
      expect.objectContaining({ itemId: ROOT, readOnly: false }),
    );
  });

  it('refuses unavailable or locked roots before opening their conversation', async () => {
    mock.query.mockImplementation((endpoint: { operation: string }) =>
      Promise.resolve(
        endpoint.operation === 'locks.get'
          ? { locked: true, unlockedUntil: null }
          : { id: ROOT, workspaceId: WORKSPACE, title: 'Private note', type: 'note' },
      ),
    );
    renderNote();
    expect(await screen.findByText('This note is unavailable')).toBeVisible();
    expect(mock.hook).not.toHaveBeenCalled();
  });

  it('resets the page model when the same companion changes providers', async () => {
    localStorage.setItem(
      `nix.pet.model.${WORKSPACE}.44444444-4444-4444-8444-444444444444.anthropic`,
      'claude-model',
    );
    const user = userEvent.setup();
    const { rerender } = render(
      <MemoryRouter initialEntries={[`/w/${WORKSPACE}/pet`]}>
        <PetPage />
      </MemoryRouter>,
    );
    await user.click(screen.getByRole('button', { name: 'More conversation actions' }));
    await user.click(screen.getByRole('menuitem', { name: 'Chat settings' }));
    expect(screen.getByRole('combobox', { name: 'Model' })).toHaveValue('claude-model');

    petSettings.provider = 'openrouter';
    rerender(
      <MemoryRouter initialEntries={[`/w/${WORKSPACE}/pet`]}>
        <PetPage />
      </MemoryRouter>,
    );
    await user.click(screen.getByRole('button', { name: 'More conversation actions' }));
    await user.click(screen.getByRole('menuitem', { name: 'Chat settings' }));
    expect(screen.getByRole('combobox', { name: 'Model' })).toHaveValue('');
    expect(screen.queryByRole('option', { name: /claude-model/ })).not.toBeInTheDocument();
    expect(screen.getByRole('checkbox', { name: /Read without asking/ })).toHaveAccessibleName(
      'Read without asking. When Workspace access is on, Pip can search and read your workspace without asking first. What it reads is sent to OpenRouter. Changes ask first unless you turn on Apply without asking in a conversation. Applies on this device.',
    );
  });

  it('keeps an unavailable companion link separate from the active conversation', () => {
    render(
      <MemoryRouter>
        <PetConversationPane workspaceId={WORKSPACE} rootItemId={null} profileId={ROOT} />
      </MemoryRouter>,
    );
    expect(screen.getByText('This companion conversation is unavailable')).toBeVisible();
    expect(screen.queryByText('AI is switched off')).toBeNull();
    expect(mock.hook).not.toHaveBeenCalled();
  });

  it('opens the AI settings tab when AI is switched off', () => {
    petSettings.enabled = false;
    render(
      <MemoryRouter initialEntries={[`/w/${WORKSPACE}/pet`]}>
        <PetPage />
      </MemoryRouter>,
    );
    expect(screen.getByRole('link', { name: 'Open Settings' })).toHaveAttribute(
      'href',
      '/w/33333333-3333-4333-8333-333333333333/settings?tab=pets',
    );
    expect(mock.hook).not.toHaveBeenCalled();
  });

  it('hands a wide window the note conversation as a pinned chat tab in the editor', async () => {
    stubViewport(true);
    render(
      <MemoryRouter initialEntries={[`/w/${WORKSPACE}/pet?root=${ROOT}`]}>
        <Routes>
          <Route path="/w/:workspaceId/pet" element={<PetPage />} />
          <Route path="/w/:workspaceId" element={<Where />} />
        </Routes>
      </MemoryRouter>,
    );
    expect(await screen.findByText(`editor?item=${ROOT}&chat=${ROOT}`)).toBeVisible();
    expect(useTabStore.getState().byPane[0]).toEqual([
      { itemId: ROOT, pinned: true },
      { itemId: chatTabId(ROOT), pinned: true },
    ]);
    expect(mock.hook).not.toHaveBeenCalled();
  });

  it.each([390, 844])(
    'keeps a touch screen %ipx wide on the page, never the desktop tab',
    async (width) => {
      // A phone (or landscape phone) answers width and coarse-pointer queries from the first render.
      globalThis.matchMedia = (query: string): MediaQueryList =>
        ({
          matches: query.includes('pointer')
            ? query.includes('coarse')
            : width >= Number(/min-width:\s*(\d+)px/.exec(query)?.[1] ?? 0),
          media: query,
          addEventListener: () => undefined,
          removeEventListener: () => undefined,
        }) as unknown as MediaQueryList;
      renderNote();
      expect(await screen.findByRole('button', { name: 'Note access: Read only' })).toBeVisible();
    },
  );
});
