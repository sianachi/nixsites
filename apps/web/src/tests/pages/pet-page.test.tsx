import { act, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Outlet, Route, Routes, useLocation } from 'react-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { PetPage } from '../../pages/pet-page';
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

  it('offers a new group chat directly from the companion', async () => {
    renderNote();
    const link = await screen.findByRole('link', { name: 'New group chat' });
    expect(link).toHaveAttribute('href', `/w/${WORKSPACE}/pet/group/new`);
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
          <Route path="/w/:workspaceId" element={<Outlet context={{ tree: { items: [] } }} />}>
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
    const chips = screen.getByRole('list', { name: 'In this chat' });
    expect(chips).toHaveTextContent('Moss');
    await user.click(screen.getByRole('button', { name: 'Remove Moss' }));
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

  it('turns on the chosen skills on the chat item itself', async () => {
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
    mock.execute.mockImplementation((endpoint: { operation: string }) =>
      Promise.resolve(
        endpoint.operation === 'items.createGroupChat'
          ? { id: ROOT }
          : endpoint.operation === 'messages.post'
            ? { message: { id: ROOT } }
            : [],
      ),
    );
    render(
      <MemoryRouter initialEntries={[`/w/${WORKSPACE}/pet/group/new`]}>
        <Routes>
          <Route path="/w/:workspaceId" element={<Outlet context={{ tree: { items: [] } }} />}>
            <Route path="pet/group/new" element={<GroupChatPage />} />
            <Route index element={<Where />} />
          </Route>
        </Routes>
      </MemoryRouter>,
    );
    await user.click(await screen.findByRole('checkbox', { name: 'Moss' }));
    await user.click(await screen.findByRole('checkbox', { name: 'house-style' }));
    await user.click(screen.getByRole('button', { name: 'Start group chat' }));
    await screen.findByText(`editor?item=${ROOT}`);
    const calls = mock.execute.mock.calls.filter(
      ([endpoint]) => (endpoint as { operation: string }).operation !== 'pets.runtime',
    );
    expect(calls.map(([endpoint]) => (endpoint as { operation: string }).operation)).toEqual([
      'items.createGroupChat',
      'skills.setEnabled',
    ]);
    expect(calls[1]?.[0]).toMatchObject({
      path: `/api/v1/items/${ROOT}/skills`,
      body: { skillIds: ['s1'] },
    });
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

  it('loads archived history only for the note conversation', async () => {
    mock.execute.mockResolvedValue({ history: [] });
    const user = userEvent.setup();
    renderNote();
    await screen.findByRole('button', { name: 'Note access: Read only' });
    await user.click(screen.getByRole('button', { name: 'More conversation actions' }));
    await user.click(screen.getByRole('menuitem', { name: 'Past conversations' }));
    await waitFor(() => {
      const request: unknown = mock.execute.mock.calls.at(-1)?.[0];
      expect(request).toHaveProperty('body.operation', 'history');
      expect(request).toHaveProperty('body.rootItemId', ROOT);
    });
  });

  it('resets the page model when the same pet changes providers', async () => {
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

  it('opens the Pets settings tab when the companion is switched off', () => {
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

  it('keeps a narrow window on the page, and a wide one without a note', async () => {
    renderNote();
    expect(await screen.findByRole('button', { name: 'Note access: Read only' })).toBeVisible();
    stubViewport(true);
    render(
      <MemoryRouter initialEntries={[`/w/${WORKSPACE}/pet`]}>
        <PetPage />
      </MemoryRouter>,
    );
    expect(screen.getAllByRole('dialog', { name: 'Conversation with Pip' }).length).toBeGreaterThan(
      0,
    );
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
