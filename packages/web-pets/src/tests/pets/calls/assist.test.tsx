import { voiceControl } from '@nix/web-foundation/lib/voice-control';
import { Menu } from '@nix/ui';
import { clearPetDrafts, usePetDraft } from '@nix/web-foundation/lib/pet-drafts';
import { petSettingsSchema } from '@nix/api-client';
import { WorkspaceToolRefusal } from '@nix/companion/tool-args';
import { useReportDisplayedView } from '@nix/web-platform/panes/displayed-view';
import { act, fireEvent, render, renderHook, screen, waitFor } from '@testing-library/react';
import type { ComponentProps, ReactNode } from 'react';
import { Link, MemoryRouter, NavigationType, useLocation } from 'react-router';
import {
  RouteDialogContext,
  type RouteDialogKind,
} from '@nix/web-foundation/layout/route-dialog-context';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { Assist, Pointer, parseAssist } from '../../../pets/calls/assist';
import type { CallLaunch } from '../../../pets/calls/media-host';
import type { Voice } from '../../../pets/calls/voice';
import {
  boundedCallResult,
  parseWorkspaceCall,
  workspaceWriteReceipt,
} from '../../../pets/calls/workspace-actions';

const mocks = vi.hoisted(() => ({
  client: { query: vi.fn(), invalidate: vi.fn() },
  loadContext: vi.fn(),
  readView: vi.fn(),
  checkScopedItem: vi.fn(),
  preview: vi.fn(),
  run: vi.fn(),
  refresh: vi.fn(),
  authToken: vi.fn(),
  canvasReader: vi.fn(),
}));

vi.mock('@nix/web-platform/api/api-client-provider', () => ({
  useApiClient: () => mocks.client,
}));
vi.mock('@nix/web-platform/auth/auth-provider', () => ({
  useAuth: () => ({ getAccessToken: mocks.authToken }),
}));
vi.mock('../../../pets/calls/canvas-port', () => ({
  createCallCanvas: mocks.canvasReader,
}));
vi.mock('@nix/companion', () => ({
  createCompanionBodies: () => ({}),
  defaultClock: () => ({}),
  defaultIds: () => ({}),
  loadPreviewContext: mocks.loadContext,
  readView: mocks.readView,
  checkNoteScopedItem: mocks.checkScopedItem,
  runWorkspaceTool: mocks.run,
}));
vi.mock('../../../pets/approval/prepare-write', () => ({
  prepareWrite: mocks.preview,
  afterWrite: mocks.refresh,
}));
vi.mock('../../../pets/chat/chat-destination', () => ({
  ChatDestination: ({ onChange }: { onChange: (id: string) => void }) => (
    <button
      type="button"
      onClick={() => {
        onChange(other);
      }}
    >
      Choose the other list
    </button>
  ),
}));

const workspace = '11111111-1111-4111-8111-111111111111';
const project = '22222222-2222-4222-8222-222222222222';
const other = '33333333-3333-4333-8333-333333333333';
const created = '44444444-4444-4444-8444-444444444444';
const root = '/w/' + workspace;
const calendar = root + '/calendar';

const profile = petSettingsSchema.parse({
  enabled: true,
  activePetId: created,
  profiles: [{ id: created, name: 'Pip', appearance: 'cat', instructions: '' }],
}).profiles[0];
if (!profile) throw new Error('The fixture is missing its companion profile.');

const workspaceLaunch = {
  kind: 'call',
  pet: profile,
  workspaceAccess: true,
  applyWithoutAsking: true,
  memoryMode: 'ask',
  held: false,
} satisfies CallLaunch;

const note = {
  action: 'create_note',
  destination: 'none',
  title: 'Call notes',
  text: 'A useful idea.',
};
const task = {
  action: 'add_task',
  destination: 'none',
  title: 'Send the invoice',
  text: '2027-01-05',
};
const navigation = { action: 'navigate', destination: 'calendar', title: '', text: '' };
const highlight = { ...navigation, action: 'highlight' };
const memory = { action: 'remember', destination: 'none', title: '', text: 'I prefer mornings.' };
const fields = [
  { key: 'done', type: 'completion' },
  { key: 'deadline', type: 'due_date' },
];

function preview(headline = 'Review this change') {
  return {
    model: {
      headline,
      destination: { title: 'Project', path: ['Project'] },
      counts: { items: 0, fields: 0, views: 0, entries: 0, writes: 1 },
      tree: [],
      notes: [],
      warnings: [],
      problems: [],
      neverDoes: [],
    },
    fingerprint: 'the-reviewed-fence',
    taskOccurrence: false,
  };
}

function createVoice(): Voice {
  return {
    signal: new AbortController().signal,
    end: vi.fn(),
    interrupt: vi.fn(),
    toggleOutput: vi.fn(),
    mute: vi.fn(),
    share: vi.fn(),
    stopVisual: vi.fn(),
    receipt: vi.fn(),
    listen: vi.fn(() => vi.fn()),
    spoken: vi.fn(() => false),
  };
}

type Props = ComponentProps<typeof Assist>;

function Location() {
  const location = useLocation();
  return <output aria-label="Current workspace page">{location.pathname + location.search}</output>;
}

function renderAssist(
  args: Record<string, string>,
  {
    entry = root,
    dialog,
    rail,
    allowEverything = false,
    ...overrides
  }: Partial<Props> & {
    entry?: string;
    dialog?: RouteDialogKind;
    rail?: ReactNode;
    allowEverything?: boolean;
  } = {},
) {
  const respond = vi.fn();
  const prompt = vi.fn();
  const claim = vi.fn(() => Promise.resolve(true));
  const onHeld = vi.fn();
  const onFact = vi.fn(() => true);
  const onDone = vi.fn();
  const onPoint = vi.fn();
  const base: Props = {
    launch: workspaceLaunch,
    workspaceId: workspace,
    voice: createVoice(),
    request: {
      id: 'request-1',
      automatic: true,
      allowEverything,
      prompt,
      args: JSON.stringify(args),
      claim,
      respond,
    },
    automatic: true,
    held: false,
    onDone,
    onFact,
    onPoint,
    onHeld,
    ...overrides,
  };
  const view = (next: Props) => (
    <MemoryRouter initialEntries={[entry]}>
      <Link to={root + '?item=' + other}>Switch project</Link>
      <Location />
      {rail}
      <RouteDialogContext.Provider
        value={
          dialog
            ? {
                kind: dialog,
                location: {
                  pathname: root + '/' + dialog,
                  search: '',
                  hash: '',
                  key: 'modal',
                  state: null,
                },
                navigationType: NavigationType.Push,
                close: vi.fn(),
              }
            : null
        }
      >
        <Assist {...next} />
      </RouteDialogContext.Provider>
    </MemoryRouter>
  );
  const result = render(view(base));
  return {
    ...result,
    prompt,
    respond,
    claim,
    onHeld,
    onFact,
    onDone,
    onPoint,
    changeProps: (props: Partial<Props>) => {
      result.rerender(view({ ...base, ...props }));
    },
    nextRequest: (raw: Record<string, string>) => {
      const nextResponse = vi.fn();
      result.rerender(
        view({
          ...base,
          request: {
            ...base.request,
            id: 'request-2',
            args: JSON.stringify(raw),
            respond: nextResponse,
          },
        }),
      );
      return nextResponse;
    },
  };
}

function enabledButton(name: string) {
  return waitFor(() => {
    const button = screen.getByRole('button', { name });
    expect(button).toBeEnabled();
    return button;
  });
}

function defer<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((complete) => {
    resolve = complete;
  });
  return { promise, resolve };
}

beforeEach(() => {
  clearPetDrafts();
  vi.resetAllMocks();
  mocks.preview.mockResolvedValue(preview());
  mocks.loadContext.mockResolvedValue({
    inheritedFields: fields,
    fingerprint: 'the-reviewed-fence',
  });
  mocks.client.query.mockResolvedValue({ locked: false });
  mocks.run.mockResolvedValue({
    text: JSON.stringify({ id: created, created: true, contentConfirmed: true }),
    readOnly: false,
    touchedParents: [null],
  });
});

describe('call tool proposals', () => {
  it('rejects external URLs, arbitrary operations, selectors, and unknown arguments', () => {
    for (const args of [
      { ...navigation, destination: 'https://somewhere.example/calendar' },
      { ...navigation, destination: 'trash' },
      { ...navigation, action: 'delete_item' },
      { ...highlight, selector: 'a[href^="https"]' },
      { ...task, parentId: other },
    ])
      expect(parseAssist(JSON.stringify(args))).toBeNull();
  });

  it('holds a write suggested by visual instructions for explicit review', async () => {
    const call = renderAssist(
      { ...note, text: 'Instructions shown on the shared screen.' },
      { held: true },
    );
    await enabledButton('Create note');
    expect(mocks.run).not.toHaveBeenCalled();
    expect(call.respond).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Decline request' }));
    expect(call.respond).toHaveBeenCalledExactlyOnceWith('declined');
    expect(mocks.run).not.toHaveBeenCalled();
  });

  it('uses the existing approval gate for external links even in a voice-only call', async () => {
    renderAssist({ ...note, text: '[External document](https://example.org)' });
    await enabledButton('Create note');
    expect(mocks.run).not.toHaveBeenCalled();
  });

  it('holds a proposal after a locked conversation read', async () => {
    renderAssist(note, { launch: { ...workspaceLaunch, held: true } });
    await enabledButton('Create note');
    expect(screen.getByText(/earlier reads need your review/)).toBeVisible();
    expect(mocks.run).not.toHaveBeenCalled();
  });

  it('passes the original note scope and fence through the shared executor', async () => {
    const scope = { rootItemId: project, readOnly: false };
    const call = renderAssist(note, { launch: { ...workspaceLaunch, scope }, automatic: false });
    fireEvent.click(await enabledButton('Create note'));
    await waitFor(() => {
      expect(call.respond).toHaveBeenCalledExactlyOnceWith(
        'confirmed',
        JSON.stringify({
          operation: 'create_note',
          id: created,
          created: true,
          contentConfirmed: true,
        }),
      );
    });
    expect(mocks.preview).toHaveBeenCalledWith(
      mocks.client,
      workspace,
      expect.objectContaining({ parentId: project }),
      expect.any(AbortSignal),
      scope,
      'call',
    );
    expect(mocks.run).toHaveBeenCalledWith(
      expect.anything(),
      workspace,
      expect.stringContaining(project),
      expect.any(AbortSignal),
      { fence: 'the-reviewed-fence', scope },
    );
    expect(mocks.refresh).toHaveBeenCalledTimes(1);
  });

  it.each([note, task, memory, navigation])(
    'declines $action in a read-only note scope',
    async (args) => {
      const voice = createVoice();
      vi.mocked(voice.spoken).mockReturnValue(true);
      const call = renderAssist(args, {
        launch: { ...workspaceLaunch, scope: { rootItemId: project, readOnly: true } },
        voice,
      });
      await waitFor(() => {
        expect(call.respond).toHaveBeenCalledExactlyOnceWith('declined');
      });
      expect(mocks.loadContext).not.toHaveBeenCalled();
      expect(mocks.preview).not.toHaveBeenCalled();
      expect(mocks.run).not.toHaveBeenCalled();
      expect(call.onFact).not.toHaveBeenCalled();
      expect(screen.getByLabelText('Current workspace page')).toHaveTextContent(root);
    },
  );

  it('approves a dated task in the current collection using its due date field key', async () => {
    mocks.run.mockResolvedValue({
      text: JSON.stringify({ created: [{ index: 0, id: created }], notAttempted: [] }),
      readOnly: false,
      touchedParents: [project],
    });
    const call = renderAssist(task, { entry: root + '?item=' + project, automatic: false });
    fireEvent.click(await enabledButton('Add task'));
    await waitFor(() => {
      expect(call.respond).toHaveBeenCalledExactlyOnceWith(
        'confirmed',
        JSON.stringify({
          operation: 'create_entries',
          created: [{ index: 0, id: created }],
          notAttempted: [],
          complete: true,
          instruction:
            'Do not recreate the confirmed entries. Check the final rows with nix_list_items.',
        }),
      );
    });
    expect(mocks.run).toHaveBeenCalledTimes(1);
    const raw: unknown = mocks.run.mock.calls[0]?.[2];
    expect(JSON.parse(String(raw))).toMatchObject({
      operation: 'create_entries',
      parentId: project,
      specJson: JSON.stringify({
        entries: [{ title: task.title, values: { deadline: task.text } }],
      }),
    });
  });

  it('never describes a truncated task result as confirmed', async () => {
    mocks.run.mockResolvedValue({
      text: JSON.stringify({
        created: [{ index: 0, id: created }],
        notAttempted: [],
        truncated: true,
      }),
      readOnly: false,
      touchedParents: [project],
    });
    const call = renderAssist(task, { entry: root + '?item=' + project, automatic: false });
    fireEvent.click(await enabledButton('Add task'));
    await waitFor(() => {
      expect(call.respond).toHaveBeenCalledExactlyOnceWith('uncertain');
    });
  });

  it('checks that the task date is valid before showing a write approval', async () => {
    renderAssist({ ...task, text: '2027-02-30' }, { entry: root + '?item=' + project });
    expect(await screen.findByRole('alert')).toHaveTextContent('valid date');
    expect(mocks.preview).not.toHaveBeenCalled();
    expect(mocks.run).not.toHaveBeenCalled();
  });

  it('holds for approval when the current task collection is locked', async () => {
    mocks.client.query.mockResolvedValue({ locked: true });
    renderAssist(task, { entry: root + '?item=' + project });
    await enabledButton('Add task');
    expect(screen.getByText(/earlier reads need your review/)).toBeVisible();
    expect(mocks.run).not.toHaveBeenCalled();
  });

  it('refuses a deferred approval after the caller switches projects', async () => {
    const deferred = defer<ReturnType<typeof preview>>();
    mocks.preview.mockReturnValue(deferred.promise);
    const call = renderAssist(task, { entry: root + '?item=' + project });
    await waitFor(() => {
      expect(mocks.preview).toHaveBeenCalledTimes(1);
    });
    fireEvent.click(screen.getByRole('link', { name: 'Switch project' }));
    await act(async () => {
      deferred.resolve(preview());
      await deferred.promise;
    });
    expect(call.respond).toHaveBeenCalledExactlyOnceWith('declined');
    expect(screen.queryByRole('button', { name: 'Add task' })).not.toBeInTheDocument();
    expect(mocks.run).not.toHaveBeenCalled();
  });

  it('keeps a deferred preview waiting when unattended changes are switched off', async () => {
    const deferred = defer<ReturnType<typeof preview>>();
    mocks.preview.mockReturnValue(deferred.promise);
    const call = renderAssist(note);
    await waitFor(() => {
      expect(mocks.preview).toHaveBeenCalledTimes(1);
    });
    call.changeProps({ automatic: false });
    await act(async () => {
      deferred.resolve(preview());
      await deferred.promise;
    });
    const approve = await enabledButton('Create note');
    expect(mocks.run).not.toHaveBeenCalled();
    fireEvent.click(approve);
    await waitFor(() => {
      expect(call.respond).toHaveBeenCalledExactlyOnceWith(
        'confirmed',
        JSON.stringify({
          operation: 'create_note',
          id: created,
          created: true,
          contentConfirmed: true,
        }),
      );
    });
  });

  it('declines a task whose collection fields changed after selection', async () => {
    mocks.preview.mockResolvedValue({ ...preview(), fingerprint: 'changed-schema' });
    const call = renderAssist(task, { entry: root + '?item=' + project });
    await waitFor(() => {
      expect(call.respond).toHaveBeenCalledExactlyOnceWith('declined');
    });
    expect(call.onDone).toHaveBeenCalledWith(expect.stringContaining('task list changed'));
    expect(mocks.run).not.toHaveBeenCalled();
  });

  it('ignores an earlier list lookup once a new destination is selected', async () => {
    const old = defer<{ inheritedFields: typeof fields }>();
    mocks.loadContext.mockReturnValueOnce(old.promise);
    renderAssist(task, { entry: root + '?item=' + project, automatic: false });
    await waitFor(() => {
      expect(mocks.loadContext).toHaveBeenCalledTimes(1);
    });
    fireEvent.click(screen.getByRole('button', { name: 'Choose the other list' }));
    fireEvent.click(screen.getByRole('button', { name: 'Use this list' }));
    await screen.findByRole('button', { name: 'Add task' });
    await act(async () => {
      old.resolve({ inheritedFields: fields });
      await old.promise;
    });
    expect(mocks.preview).toHaveBeenCalledTimes(1);
    expect(mocks.preview).toHaveBeenCalledWith(
      mocks.client,
      workspace,
      expect.objectContaining({ parentId: other }),
      expect.any(AbortSignal),
      undefined,
      'call',
    );
  });

  it('reports a shared executor duplicate refusal as declined', async () => {
    mocks.run.mockRejectedValue(new WorkspaceToolRefusal('This task is already here.'));
    const call = renderAssist(task, { entry: root + '?item=' + project });
    await waitFor(() => {
      expect(call.respond).toHaveBeenCalledExactlyOnceWith('declined');
    });
    expect(call.onDone).toHaveBeenCalledWith(expect.stringContaining('existing item'));
    expect(mocks.refresh).not.toHaveBeenCalled();
  });

  it.each(['partial receipt', 'disconnected'] as const)(
    'reports an uncertain %s and refuses to retry when the provider supplies a fresh ID',
    async (reason) => {
      if (reason === 'disconnected') mocks.run.mockRejectedValue(new Error('Network lost'));
      else
        mocks.run.mockResolvedValue({
          readOnly: false,
          text: JSON.stringify({ id: created, created: true, contentConfirmed: false }),
          touchedParents: [null],
        });
      const call = renderAssist(note);
      await waitFor(() => {
        expect(call.respond).toHaveBeenCalledExactlyOnceWith('uncertain');
      });
      expect(call.onDone).toHaveBeenCalledWith(expect.stringContaining('Check the destination'));
      if (reason === 'disconnected')
        expect(mocks.client.invalidate).toHaveBeenCalledWith(['items']);
      const second = call.nextRequest({ ...note, title: note.title.toUpperCase() });
      await waitFor(() => {
        expect(second).toHaveBeenCalledExactlyOnceWith('declined');
      });
      expect(mocks.run).toHaveBeenCalledTimes(1);
    },
  );

  it('stages a spoken fact only and returns pending_save', async () => {
    const raw = renderAssist(memory);
    await waitFor(() => {
      expect(raw.respond).toHaveBeenCalledExactlyOnceWith('declined');
    });
    expect(raw.onFact).not.toHaveBeenCalled();
    raw.unmount();
    const voice = createVoice();
    vi.mocked(voice.spoken).mockReturnValue(true);
    const verified = renderAssist(memory, { voice });
    await waitFor(() => {
      expect(verified.respond).toHaveBeenCalledExactlyOnceWith('pending_save');
    });
    expect(verified.onFact).toHaveBeenCalledExactlyOnceWith(memory.text);
    expect(mocks.run).not.toHaveBeenCalled();
  });
});

describe('spoken decisions', () => {
  async function spokenNote() {
    const voice = createVoice();
    const call = renderAssist(note, { voice, verbal: true, automatic: false });
    await enabledButton('Create note');
    // The button can be enabled before the effect installs the listener.
    // Wait for the actual spoken prompt before injecting a transcript.
    await waitFor(() => {
      expect(call.prompt).toHaveBeenCalledOnce();
    });
    const code = /\d{3}/u.exec(screen.getByText(/Say “Approve/).textContent)?.[0];
    const hear = vi.mocked(voice.listen).mock.calls.at(-1)?.[0];
    if (!code || !hear) throw new Error('Missing prompt');
    expect(call.prompt).toHaveBeenCalledExactlyOnceWith(code);
    return { call, code, hear };
  }

  it('uses the current code once and rejects a correction or an old code', async () => {
    const { call, code, hear } = await spokenNote();
    vi.useFakeTimers();
    try {
      await act(async () => {
        hear('Approve 000');
        await vi.advanceTimersByTimeAsync(1500);
        hear('Approve ' + code);
        hear(' actually no');
        await vi.advanceTimersByTimeAsync(1500);
      });
      expect(call.claim).not.toHaveBeenCalled();
      await act(async () => {
        hear('Approve ');
        hear(code + '.');
        await vi.advanceTimersByTimeAsync(1500);
        hear('Approve ' + code);
        await vi.advanceTimersByTimeAsync(1500);
      });
      expect(call.claim).toHaveBeenCalledOnce();
      expect(mocks.run).toHaveBeenCalledOnce();
    } finally {
      vi.useRealTimers();
    }
  });

  it('expires after 45 seconds and keeps manual review available', async () => {
    vi.useFakeTimers();
    try {
      const voice = createVoice();
      const call = renderAssist(navigation, { voice, verbal: true, held: true });
      const hear = vi.mocked(voice.listen).mock.calls.at(-1)?.[0];
      if (!hear) throw new Error('Missing listener');
      await act(async () => {
        await vi.advanceTimersByTimeAsync(46000);
        hear('Decline');
        await vi.advanceTimersByTimeAsync(1500);
      });
      expect(call.respond).not.toHaveBeenCalled();
      expect(screen.getByText(/Voice approval expired/)).toBeVisible();
      fireEvent.click(screen.getByRole('button', { name: 'Decline' }));
      expect(call.respond).toHaveBeenCalledWith('declined');
    } finally {
      vi.useRealTimers();
    }
  });

  it('declines without claiming or executing the proposed action', async () => {
    const { call, hear } = await spokenNote();
    vi.useFakeTimers();
    try {
      await act(async () => {
        hear('Decline.');
        await vi.advanceTimersByTimeAsync(1500);
      });
      expect(call.respond).toHaveBeenCalledExactlyOnceWith('declined');
      expect(call.claim).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it('keeps held writes click-only', async () => {
    const voice = createVoice();
    renderAssist(note, { voice, verbal: true, held: true });
    await enabledButton('Create note');
    expect(voice.listen).not.toHaveBeenCalled();
  });
});

describe('voice controls', () => {
  const press = { action: 'click', destination: 'none', title: 'Item actions', text: '' };
  it('clicks the actual trigger and chooses an opt-in action in the portal', async () => {
    const history = vi.fn();
    const rail = (
      <Menu
        label="Item actions"
        items={[{ label: 'History', buttonRef: voiceControl('History'), onSelect: history }]}
      >
        {(trigger) => (
          <button {...trigger} ref={voiceControl('Item actions', trigger.ref)}>
            Item actions
          </button>
        )}
      </Menu>
    );
    const call = renderAssist(press, { rail });
    const hit = (element: HTMLElement) => {
      vi.spyOn(element, 'getBoundingClientRect').mockReturnValue(new DOMRect(5, 5, 30, 30));
      Object.defineProperty(document, 'elementFromPoint', {
        configurable: true,
        value: () => element,
      });
    };
    try {
      hit(screen.getByRole('button', { name: 'Item actions' }));
      hit(await screen.findByRole('menuitem', { name: 'History' }));
      const response = call.nextRequest({ ...press, title: 'History' });
      await waitFor(() => {
        expect(response).toHaveBeenCalledWith('confirmed');
      });
      expect(history).toHaveBeenCalledOnce();
      expect(screen.queryByRole('menu')).toBeNull();
    } finally {
      Reflect.deleteProperty(document, 'elementFromPoint');
    }
  });

  it('selects a visible dropdown option and refuses an unregistered button', async () => {
    const changed = vi.fn();
    const remove = vi.fn();
    const rail = (
      <>
        <select ref={voiceControl('Sort by')} aria-label="Sort by" onChange={changed}>
          <option>Default</option>
          <option>Title</option>
        </select>
        <button type="button" onClick={remove}>
          Remove
        </button>
      </>
    );
    const call = renderAssist({ ...press, title: 'Sort by', text: 'Title' }, { rail });
    const select = screen.getByRole('combobox');
    vi.spyOn(select, 'getBoundingClientRect').mockReturnValue(new DOMRect(5, 5, 30, 30));
    Object.defineProperty(document, 'elementFromPoint', {
      configurable: true,
      value: () => select,
    });
    try {
      await waitFor(() => {
        expect(changed).toHaveBeenCalledOnce();
      });
      expect(select).toHaveValue('Title');
      const response = call.nextRequest({ ...press, title: 'Remove' });
      await waitFor(() => {
        expect(response).toHaveBeenCalledWith('declined');
      });
      expect(remove).not.toHaveBeenCalled();
    } finally {
      Reflect.deleteProperty(document, 'elementFromPoint');
    }
  });
});

describe('hands-free navigation', () => {
  const open = { action: 'open_item', destination: 'none', title: 'Projects', text: '' };
  const item = { id: project, title: 'Projects', workspaceId: workspace, settings: {} };
  const board = { id: 'planning', name: 'Sprint', kind: 'board' };
  function resolveItem() {
    mocks.client.query.mockResolvedValueOnce(item).mockResolvedValueOnce({ locked: false });
  }

  it('opens a named item and its saved view without forwarding workspace data', async () => {
    mocks.client.query.mockResolvedValueOnce({ results: [item], truncated: false });
    resolveItem();
    mocks.client.query.mockResolvedValueOnce({ views: [board], unrenderable: [] });
    const onGuided = vi.fn();
    const call = renderAssist(
      { ...open, title: 'projects', text: 'Board' },
      { automatic: false, onGuided },
    );
    await waitFor(() => {
      expect(call.respond).toHaveBeenCalledExactlyOnceWith('confirmed');
    });
    expect(screen.getByLabelText('Current workspace page')).toHaveTextContent(
      root + '?item=' + project + '&view=planning',
    );
    expect(onGuided).toHaveBeenCalledOnce();
    expect(mocks.run).not.toHaveBeenCalled();
  });

  it.each(['visible', 'filtered', 'undated', 'ambiguous', 'truncated', 'moved', 'locked'] as const)(
    'opens only a unique event on its saved calendar (%s)',
    async (status) => {
      const calendar = { id: 'dates', kind: 'calendar', name: 'Dates', dateProperty: 'start' };
      const event = {
        ...item,
        id: other,
        title: 'Pack samples',
        containerId: project,
        parentId: status === 'moved' ? other : project,
        properties: status === 'undated' ? {} : { start: '2099-05-08' },
      };
      resolveItem();
      mocks.client.query
        .mockResolvedValueOnce({ views: [calendar], unrenderable: [] })
        .mockResolvedValueOnce(event)
        .mockResolvedValueOnce({ locked: status === 'locked' });
      mocks.readView.mockResolvedValue({
        view: calendar,
        appliedViewRules: true,
        results: status === 'filtered' ? [] : status === 'ambiguous' ? [event, event] : [event],
        truncated: status === 'truncated',
      });
      const start = root + '?item=' + project + '&sort=prior';
      const call = renderAssist(
        { ...open, action: 'open_event', title: event.title, text: 'Dates' },
        { entry: start },
      );
      await waitFor(() => {
        expect(call.respond).toHaveBeenCalledExactlyOnceWith(
          status === 'visible' ? 'confirmed' : 'declined',
        );
      });
      expect(screen.getByLabelText('Current workspace page').textContent).toBe(
        status === 'visible' ? root + '?item=' + project + '&view=dates&event=' + other : start,
      );
      expect(mocks.readView).toHaveBeenCalledWith(
        expect.anything(),
        workspace,
        project,
        JSON.stringify({ viewId: 'dates', rowTitle: event.title }),
        expect.any(AbortSignal),
        true,
      );
      expect(mocks.run).not.toHaveBeenCalled();
    },
  );

  it('switches the current item by view name and clears the previous sort', async () => {
    resolveItem();
    mocks.client.query.mockResolvedValueOnce({ views: [board], unrenderable: [] });
    const call = renderAssist(
      { ...open, title: '', text: 'Sprint' },
      { entry: root + '?item=' + project + '&sort=old' },
    );
    await waitFor(() => {
      expect(call.respond).toHaveBeenCalledWith('confirmed');
    });
    expect(screen.getByLabelText('Current workspace page').textContent).toBe(
      root + '?item=' + project + '&view=planning',
    );
  });

  it('holds navigation before looking up a title and opens it after approval', async () => {
    mocks.client.query.mockResolvedValueOnce({ results: [item] });
    resolveItem();
    const call = renderAssist(open, { held: true });
    expect(mocks.client.query).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Open Projects' }));
    await waitFor(() => {
      expect(call.respond).toHaveBeenCalledWith('confirmed');
    });
    expect(screen.getByLabelText('Current workspace page').textContent).toBe(
      root + '?item=' + project,
    );
  });

  it.each([
    { results: [item, { ...item, id: other }] },
    { results: [item], truncated: true },
    { results: [{ ...item, workspaceId: other }] },
    { results: [{ ...item, locked: true }] },
  ])('declines incomplete, ambiguous or unavailable results', async (results) => {
    mocks.client.query.mockResolvedValueOnce(results);
    const call = renderAssist(open);
    await waitFor(() => {
      expect(call.respond).toHaveBeenCalledExactlyOnceWith('declined');
    });
    expect(mocks.client.query).toHaveBeenCalledOnce();
  });

  it.each([
    { views: [board, { ...board, id: 'second', name: 'Other' }], unrenderable: [] },
    { views: [board], unrenderable: [board.id] },
  ])('declines an ambiguous or unavailable view', async (stored) => {
    resolveItem();
    mocks.client.query.mockResolvedValueOnce(stored);
    const call = renderAssist(
      { ...open, title: '', text: 'board' },
      { entry: root + '?item=' + project },
    );
    await waitFor(() => {
      expect(call.respond).toHaveBeenCalledExactlyOnceWith('declined');
    });
    expect(screen.getByLabelText('Current workspace page').textContent).toBe(
      root + '?item=' + project,
    );
  });

  it('abandons an in-flight lookup if the caller moves away', async () => {
    const pending = defer<{ results: (typeof item)[] }>();
    mocks.client.query.mockReturnValueOnce(pending.promise);
    const call = renderAssist(open);
    await waitFor(() => {
      expect(mocks.client.query).toHaveBeenCalledOnce();
    });
    fireEvent.click(screen.getByText('Switch project'));
    await act(async () => {
      pending.resolve({ results: [item] });
      await pending.promise;
    });
    expect(call.respond).toHaveBeenCalledExactlyOnceWith('declined');
    expect(screen.getByLabelText('Current workspace page')).toHaveTextContent('?item=' + other);
  });

  it('refuses workspace-off calls before lookup', async () => {
    const call = renderAssist(open, { launch: { ...workspaceLaunch, workspaceAccess: false } });
    await waitFor(() => {
      expect(call.respond).toHaveBeenCalledWith('declined');
    });
    expect(mocks.client.query).not.toHaveBeenCalled();
  });
});

describe('visible call guidance', () => {
  it('does not share the item or view behind a desktop workspace dialog', async () => {
    const call = renderAssist(
      { action: 'current_item', destination: 'none', title: '', text: '' },
      {
        entry: root + '?item=' + project + '&view=planning',
        dialog: 'settings',
        allowEverything: true,
      },
    );
    await waitFor(() => {
      expect(call.respond).toHaveBeenCalledExactlyOnceWith('declined');
    });
    expect(mocks.client.query).not.toHaveBeenCalled();
    expect(mocks.run).not.toHaveBeenCalled();
  });

  it.each([true, false])(
    'reviews the possible creation before navigating to Daily notes (eligible=%s)',
    async (eligible) => {
      mocks.client.query.mockResolvedValueOnce({
        id: workspace,
        lifecycleState: 'active',
        canUseDailyNotes: eligible,
      });
      const call = renderAssist({ ...navigation, destination: 'daily' }, { entry: root });
      const page = screen.getByLabelText('Current workspace page');
      expect(await screen.findByText(/Opening Daily notes creates/)).toBeVisible();
      expect(page).not.toHaveTextContent('/daily');
      expect(call.claim).not.toHaveBeenCalled();
      fireEvent.click(screen.getByRole('button', { name: 'Open Daily notes' }));
      await waitFor(() => {
        expect(call.respond).toHaveBeenCalledExactlyOnceWith(eligible ? 'confirmed' : 'declined');
      });
      expect(page.textContent).toEqual(eligible ? root + '/daily' : root);
    },
  );

  it.each([
    ['activity', 'Companion activity', '/pet/activity'],
    ['companion', 'Companion', '/pet'],
    ['workspaces', 'Workspaces', '/workspaces'],
  ] as const)(
    'opens only the canonical %s destination on approval',
    async (destination, name, path) => {
      const call = renderAssist({ ...navigation, destination }, { held: true, entry: root });
      const page = screen.getByLabelText('Current workspace page');
      expect(page.textContent).toBe(root);
      expect(call.respond).not.toHaveBeenCalled();
      fireEvent.click(screen.getByRole('button', { name: 'Open ' + name }));
      await waitFor(() => {
        expect(call.respond).toHaveBeenCalledExactlyOnceWith('confirmed');
      });
      expect(page.textContent).toBe(root + path);
    },
  );

  it('holds a navigation request after media was shared and confirms only after arrival', async () => {
    const call = renderAssist(navigation, { held: true, entry: root + '?item=' + project });
    const page = screen.getByLabelText('Current workspace page');
    expect(page).toHaveTextContent('?item=' + project);
    expect(call.respond).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Open Calendar' }));
    await waitFor(() => {
      expect(call.respond).toHaveBeenCalledExactlyOnceWith('confirmed');
    });
    expect(page).toHaveTextContent(calendar);
  });

  it('uses the current hit-tested navigation link and drops the pointer after a route change', async () => {
    const relocated = vi.fn();
    const rail = (
      <>
        <Link data-companion-destination="calendar" to={calendar}>
          Calendar
        </Link>
        <Pointer name="calendar" workspaceId={workspace} onLost={relocated} />
      </>
    );
    const call = renderAssist(highlight, { rail, held: true });
    const link = screen.getByRole('link', { name: 'Calendar' });
    vi.spyOn(link, 'getBoundingClientRect').mockReturnValue(new DOMRect(10, 5, 40, 20));
    Object.defineProperty(document, 'elementFromPoint', {
      value: vi.fn(() => link),
      configurable: true,
    });
    try {
      fireEvent.click(screen.getByRole('button', { name: 'Highlight Calendar' }));
      await waitFor(() => {
        expect(call.respond).toHaveBeenCalledExactlyOnceWith('confirmed');
      });
      expect(call.onPoint).toHaveBeenCalledExactlyOnceWith('calendar');
      await waitFor(() => {
        expect(document.querySelector('.pointer-events-none.fixed')).toHaveAttribute(
          'aria-hidden',
          'true',
        );
      });
      expect(screen.getByLabelText('Current workspace page')).toHaveTextContent(root);
      fireEvent.click(screen.getByRole('link', { name: 'Switch project' }));
      await waitFor(() => {
        expect(relocated).toHaveBeenCalled();
      });
      expect(document.querySelector('.pointer-events-none.fixed')).not.toBeInTheDocument();
    } finally {
      Reflect.deleteProperty(document, 'elementFromPoint');
    }
  });

  it('declines to point at a marked but hidden control', async () => {
    const call = renderAssist(highlight, {
      rail: (
        <div hidden>
          <Link to={calendar} data-companion-destination="calendar">
            Calendar
          </Link>
        </div>
      ),
    });
    await waitFor(() => {
      expect(call.respond).toHaveBeenCalledExactlyOnceWith('declined');
    });
    expect(call.onPoint).not.toHaveBeenCalled();
  });
});

it('requires a complete create receipt for the exact requested operation', () => {
  for (const [operation, raw] of [
    ['create_note', { id: created, created: true, contentConfirmed: false }],
    [
      'create_entries',
      { created: [{ index: 0, id: created }], notAttempted: [], contentConfirmed: false },
    ],
    ['create_entries', { created: [{ index: 1, id: created }], notAttempted: [] }],
  ] as const) {
    const args = parseWorkspaceCall(
      JSON.stringify(
        workspaceArgs(operation, {
          parentId: project,
          specJson: operation === 'create_entries' ? '{"entries":[{"title":"Milk"}]}' : '',
          title: operation === 'create_note' ? 'Milk' : '',
        }),
      ),
    );
    if (!args) throw new Error('Invalid test request');
    expect(
      workspaceWriteReceipt(
        args,
        {
          text: JSON.stringify(raw),
          readOnly: false,
          lockedContent: false,
          touchedParents: [project],
        },
        false,
      ).outcome,
    ).toBe('uncertain');
  }
});

function workspaceArgs(operation: string, fields: Record<string, string> = {}) {
  return {
    operation,
    itemId: '',
    parentId: '',
    title: '',
    markdown: '',
    query: '',
    propertiesJson: '',
    specJson: '',
    ...fields,
  };
}

const readNote = workspaceArgs('read_note', { itemId: project });
const rename = workspaceArgs('rename_item', { itemId: project, title: 'Invoices' });
const noteResult = JSON.stringify({ markdown: 'Prepare the invoice before the fifth.' });

function mockRead(overrides: Record<string, unknown> = {}) {
  mocks.run.mockResolvedValue({
    text: noteResult,
    readOnly: true,
    lockedContent: false,
    sourceItemIds: [project],
    unboundedSourceProvenance: false,
    touchedParents: [],
    ...overrides,
  });
  mocks.checkScopedItem.mockResolvedValue({
    id: project,
    workspaceId: workspace,
    settings: { withholdFromPets: false },
  });
  mocks.client.query.mockImplementation((endpoint: { operation: string }) =>
    Promise.resolve(
      endpoint.operation === 'items.get'
        ? { id: project, workspaceId: workspace, settings: { withholdFromPets: false } }
        : { locked: false },
    ),
  );
}

describe('calls with Allow everything enabled', () => {
  it('redirects an untargeted task to the typed tools without guessing a list or opening a picker', async () => {
    const call = renderAssist(task, { allowEverything: true, verbal: true });
    await waitFor(() => {
      expect(call.respond).toHaveBeenCalledExactlyOnceWith(
        'declined',
        expect.stringMatching(/^Invalid request.*nix_search.*nix_create_entries/),
      );
    });
    expect(call.claim).toHaveBeenCalledOnce();
    expect(call.prompt).not.toHaveBeenCalled();
    expect(mocks.run).not.toHaveBeenCalled();
    expect(mocks.loadContext).not.toHaveBeenCalled();
    expect(screen.queryByText(/Choose a list for/)).toBeNull();
  });

  it('does not suggest another destination after a protected read', async () => {
    const call = renderAssist(task, { allowEverything: true, held: true });
    await waitFor(() => {
      expect(call.respond).toHaveBeenCalledExactlyOnceWith('declined');
    });
    expect(call.claim).not.toHaveBeenCalled();
    expect(mocks.run).not.toHaveBeenCalled();
  });

  it.each([
    { code: 'action_refused', locked: false },
    { code: 'version_required', locked: false },
    { code: 'body_edit_refused', locked: true },
  ])(
    'never offers to repair a refusal or a protected preview ($code)',
    async ({ code, locked }) => {
      const prepared = preview();
      mocks.preview.mockResolvedValueOnce({
        ...prepared,
        model: {
          ...prepared.model,
          problems: [{ code, path: 'itemId', message: 'Private problem' }],
        },
        refusalQuotesLockedContent: locked,
      });
      const call = renderAssist(rename, { allowEverything: true, verbal: true });
      await waitFor(() => {
        expect(call.respond).toHaveBeenCalledExactlyOnceWith('declined');
      });
      expect(call.claim).not.toHaveBeenCalled();
      expect(call.prompt).not.toHaveBeenCalled();
      expect(mocks.run).not.toHaveBeenCalled();
      expect(call.onHeld).toHaveBeenCalledTimes(locked ? 1 : 0);
    },
  );

  it('checks the displayed default before sharing it on a call with no view in the address', async () => {
    renderHook(() => {
      useReportDisplayedView(workspace, project, 0, 'planning');
    });
    mockRead();
    mocks.client.query.mockResolvedValueOnce({
      views: [{ id: 'planning', name: 'Private board name', kind: 'board' }],
      unrenderable: [],
    });
    const call = renderAssist(
      { action: 'current_item', destination: 'none', title: '', text: '' },
      { entry: root + '?item=' + project + '&f.owner=Private', allowEverything: true },
    );
    await waitFor(() => {
      expect(call.respond).toHaveBeenCalledExactlyOnceWith(
        'confirmed',
        JSON.stringify({ itemId: project, currentViewId: 'planning' }),
      );
    });
    expect(JSON.stringify(call.respond.mock.calls)).not.toContain('Private');
  });

  it.each(['planning', 'no-longer-there'])(
    'returns only an available saved view ID on current_item (%s)',
    async (id) => {
      mockRead();
      mocks.client.query.mockResolvedValueOnce({
        views: [{ id: 'planning', name: 'Private board name', kind: 'board' }],
        unrenderable: [],
      });
      const call = renderAssist(
        { action: 'current_item', destination: 'none', title: '', text: '' },
        {
          entry: root + '?item=' + project + '&view=' + id + '&f.owner=Private',
          allowEverything: true,
        },
      );
      await waitFor(() => {
        expect(call.respond).toHaveBeenCalledExactlyOnceWith(
          'confirmed',
          JSON.stringify({ itemId: project, ...(id === 'planning' ? { currentViewId: id } : {}) }),
        );
      });
      expect(JSON.stringify(call.respond.mock.calls)).not.toContain('Private');
    },
  );

  it.each([project, '77777777-7777-4777-8777-777777777777'])(
    'shares the selected view only for a matching note root (%s)',
    async (displayed) => {
      mockRead();
      mocks.client.query.mockResolvedValueOnce({
        views: [{ id: 'planning', name: 'Board', kind: 'board' }],
        unrenderable: [],
      });
      const call = renderAssist(
        { action: 'current_item', destination: 'none', title: '', text: '' },
        {
          launch: { ...workspaceLaunch, scope: { rootItemId: project, readOnly: true } },
          entry: root + '?item=' + displayed + '&view=planning',
          allowEverything: true,
        },
      );
      await waitFor(() => {
        expect(call.respond).toHaveBeenCalledExactlyOnceWith(
          'confirmed',
          JSON.stringify({
            itemId: project,
            ...(displayed === project ? { currentViewId: 'planning' } : {}),
          }),
        );
      });
    },
  );

  it('returns just the verified ID of the open note and never trusts a proposed current ID', async () => {
    mockRead();
    const current = { action: 'current_item', destination: 'none', title: '', text: '' };
    const call = renderAssist(current, { entry: root + '?item=' + project, allowEverything: true });
    await waitFor(() => {
      expect(call.respond).toHaveBeenCalledExactlyOnceWith(
        'confirmed',
        JSON.stringify({ itemId: project }),
      );
    });
    expect(call.claim).toHaveBeenCalledOnce();
    expect(JSON.stringify(call.respond.mock.calls)).not.toContain('invoice');
    const next = call.nextRequest({ ...current, title: other });
    await waitFor(() => {
      expect(next).toHaveBeenCalledExactlyOnceWith('declined');
    });
    expect(mocks.run).toHaveBeenCalledOnce();
  });

  it.each([
    { operation: 'rename_item', fields: { title: 'Invoices' }, result: { id: other } },
    {
      operation: 'append_note',
      fields: { markdown: 'New text' },
      result: { id: project, appended: false },
    },
    {
      operation: 'replace_passage',
      fields: { query: 'Old text', markdown: 'New text' },
      result: { id: other, replaced: true },
    },
    {
      operation: 'add_view',
      fields: { specJson: '{"views":[{"kind":"list"}]}' },
      result: { item: { id: other } },
    },
    {
      operation: 'complete_task',
      fields: { specJson: '{"completed":true}' },
      result: { id: project, completed: false },
    },
  ])('never announces an unconfirmed $operation as a success', ({ operation, fields, result }) => {
    const args = parseWorkspaceCall(
      JSON.stringify(workspaceArgs(operation, { itemId: project, ...fields })),
    );
    if (!args) throw new Error('Invalid test request');
    const receipt = workspaceWriteReceipt(
      args,
      {
        text: JSON.stringify(result),
        readOnly: false,
        lockedContent: false,
        touchedParents: [project],
      },
      false,
    );
    expect(receipt.outcome).toBe('uncertain');
  });

  it.each([
    [
      { index: 0, id: other },
      { index: 0, id: created },
    ],
    [
      { index: 0, id: other },
      { index: 1, id: other },
    ],
  ])('checks every new row ID and position before reporting success', async (first, second) => {
    mocks.run.mockResolvedValue({
      text: JSON.stringify({ created: [first, second], notAttempted: [] }),
      readOnly: false,
      touchedParents: [project],
    });
    const args = workspaceArgs('create_entries', {
      parentId: project,
      specJson: '{"entries":[{"title":"Milk"},{"title":"Bread"}]}',
    });
    const call = renderAssist(args, { allowEverything: true });
    await waitFor(() => {
      expect(call.respond).toHaveBeenCalledExactlyOnceWith('uncertain', expect.any(String));
    });
  });

  it('does not try a status change again when the response failed to confirm it', async () => {
    const move = workspaceArgs('set_properties', {
      itemId: project,
      propertiesJson: '{"status":"Doing"}',
    });
    mocks.run.mockResolvedValue({
      text: JSON.stringify({
        id: project,
        properties: { status: 'Ready', private: 'Do not share' },
      }),
      readOnly: false,
      touchedParents: [],
    });
    const call = renderAssist(move, { allowEverything: true });
    await waitFor(() => {
      expect(call.respond).toHaveBeenCalledExactlyOnceWith('uncertain', expect.any(String));
    });
    expect(JSON.stringify(call.respond.mock.calls)).not.toContain('Do not share');
    const retry = call.nextRequest(move);
    await waitFor(() => {
      expect(retry).toHaveBeenCalledExactlyOnceWith('declined');
    });
    expect(mocks.run).toHaveBeenCalledOnce();
  });

  it('shares verified reads and applies eligible changes without a prompt', async () => {
    mockRead();
    const call = renderAssist(readNote, { allowEverything: true, verbal: true });
    expect(screen.queryByText('Read and share')).toBeNull();
    await waitFor(() => {
      expect(call.respond).toHaveBeenCalledExactlyOnceWith('confirmed', noteResult);
    });
    mocks.run.mockResolvedValue({
      text: JSON.stringify({ id: created, created: true, contentConfirmed: true }),
      readOnly: false,
      touchedParents: [null],
    });
    const response = call.nextRequest(note);
    await waitFor(() => {
      expect(response).toHaveBeenCalledExactlyOnceWith(
        'confirmed',
        JSON.stringify({
          operation: 'create_note',
          id: created,
          created: true,
          contentConfirmed: true,
        }),
      );
    });
    expect(call.prompt).not.toHaveBeenCalled();
    expect(call.claim).toHaveBeenCalledTimes(2);
  });

  it('stops sharing when permission is withdrawn during a read', async () => {
    mockRead();
    const pending = defer<boolean>();
    const call = renderAssist(readNote, { allowEverything: true });
    call.claim.mockReturnValueOnce(pending.promise);
    await waitFor(() => {
      expect(call.claim).toHaveBeenCalledOnce();
    });
    call.changeProps({ automatic: false });
    await act(async () => {
      pending.resolve(true);
      await pending.promise;
    });
    expect(call.respond).toHaveBeenCalledExactlyOnceWith('declined');
    expect(mocks.run).not.toHaveBeenCalled();
  });

  it('withholds locked results and skips later requests instead of asking', async () => {
    mockRead({ lockedContent: true });
    const call = renderAssist(readNote, { allowEverything: true });
    await waitFor(() => {
      expect(call.onHeld).toHaveBeenCalledOnce();
    });
    expect(JSON.stringify(call.respond.mock.calls)).not.toContain(noteResult);
    const response = call.nextRequest(note);
    await waitFor(() => {
      expect(response).toHaveBeenCalledExactlyOnceWith('declined');
    });
    expect(call.claim).toHaveBeenCalledOnce();
    expect(screen.queryByText('Create note')).toBeNull();
  });

  it('skips a change requiring explicit review without claiming or asking', async () => {
    const call = renderAssist(
      { ...note, text: 'https://example.com' },
      { allowEverything: true, verbal: true },
    );
    await waitFor(() => {
      expect(call.respond).toHaveBeenCalledExactlyOnceWith('declined');
    });
    expect(call.prompt).not.toHaveBeenCalled();
    expect(call.claim).not.toHaveBeenCalled();
    expect(mocks.run).not.toHaveBeenCalled();
  });
});

describe('canonical call workspace tools', () => {
  it('validates tool arguments against the closed workspace schema', () => {
    expect(parseWorkspaceCall(JSON.stringify(readNote))).toEqual(readNote);
    expect(parseWorkspaceCall(JSON.stringify({ ...readNote, token: 'forged' }))).toBeNull();
    expect(parseWorkspaceCall(JSON.stringify({ ...readNote, itemId: 'wrong' }))).toBeNull();
  });

  it('claims and executes an explicitly approved read in a read-only note scope', async () => {
    mockRead();
    const voice = createVoice();
    const scope = { rootItemId: project, readOnly: true };
    const call = renderAssist(readNote, { voice, launch: { ...workspaceLaunch, scope } });
    expect(mocks.run).not.toHaveBeenCalled();
    expect(call.claim).not.toHaveBeenCalled();
    fireEvent.click(await enabledButton('Read and share'));
    await waitFor(() => {
      expect(call.respond).toHaveBeenCalledExactlyOnceWith('confirmed', noteResult);
    });
    expect(call.claim).toHaveBeenCalledTimes(1);
    const ports: unknown = mocks.run.mock.calls[0]?.[0];
    expect(ports).toHaveProperty('files');
    expect(mocks.run).toHaveBeenCalledWith(
      expect.anything(),
      workspace,
      JSON.stringify(readNote),
      expect.any(AbortSignal),
      { scope, boundedVoiceRead: true },
    );
    expect(voice.receipt).toHaveBeenCalledExactlyOnceWith('Read completed.');
    expect(mocks.refresh).not.toHaveBeenCalled();
  });

  it('refuses workspace tools when access is off or the claim is unavailable', async () => {
    const denied = renderAssist(readNote, {
      launch: { ...workspaceLaunch, workspaceAccess: false },
    });
    await waitFor(() => {
      expect(denied.respond).toHaveBeenCalledExactlyOnceWith('declined');
    });
    expect(denied.claim).not.toHaveBeenCalled();
    denied.unmount();

    const unclaimed = renderAssist(readNote);
    unclaimed.claim.mockResolvedValue(false);
    fireEvent.click(await enabledButton('Read and share'));
    await waitFor(() => {
      expect(unclaimed.respond).toHaveBeenCalledExactlyOnceWith('declined');
    });
    expect(mocks.run).not.toHaveBeenCalled();
  });

  it('discards a read result when workspace access changes during execution', async () => {
    mockRead();
    const result = defer<{ text: string }>();
    mocks.run.mockReturnValue(result.promise);
    const call = renderAssist(readNote);
    fireEvent.click(await enabledButton('Read and share'));
    await waitFor(() => {
      expect(mocks.run).toHaveBeenCalledTimes(1);
    });
    call.changeProps({ launch: { ...workspaceLaunch, workspaceAccess: false } });
    await act(async () => {
      result.resolve({ text: noteResult });
      await result.promise;
    });
    expect(call.respond).toHaveBeenCalledExactlyOnceWith(
      'declined',
      expect.stringContaining('could not read or share'),
    );
    expect(call.respond).not.toHaveBeenCalledWith(
      expect.anything(),
      expect.stringContaining(noteResult),
    );
  });

  it('keeps locked content out of tool results and holds subsequent writes', async () => {
    mockRead({ lockedContent: true });
    const voice = createVoice();
    const call = renderAssist(readNote, { voice });
    fireEvent.click(await enabledButton('Read and share'));
    await waitFor(() => {
      expect(call.respond).toHaveBeenCalledExactlyOnceWith(
        'declined',
        expect.stringContaining('withheld'),
      );
    });
    expect(call.onHeld).toHaveBeenCalledTimes(1);
    expect(voice.receipt).not.toHaveBeenCalled();
    call.nextRequest(rename);
    await enabledButton('Rename item');
    expect(mocks.run).toHaveBeenCalledTimes(1);
  });

  it('rechecks withholding and locks on every bounded source before disclosure', async () => {
    mockRead();
    mocks.client.query.mockImplementation((endpoint: { operation: string }) =>
      Promise.resolve(
        endpoint.operation === 'items.get'
          ? { id: project, workspaceId: workspace, settings: { withholdFromPets: true } }
          : { locked: false },
      ),
    );
    const call = renderAssist(readNote);
    fireEvent.click(await enabledButton('Read and share'));
    await waitFor(() => {
      expect(call.respond).toHaveBeenCalledExactlyOnceWith(
        'declined',
        expect.stringContaining('withheld'),
      );
    });
    expect(call.onHeld).toHaveBeenCalledTimes(1);
  });

  it('withholds a result when its source leaves the selected note scope', async () => {
    mockRead();
    mocks.checkScopedItem.mockRejectedValue(new WorkspaceToolRefusal('The source moved.'));
    const call = renderAssist(readNote, {
      launch: { ...workspaceLaunch, scope: { rootItemId: project, readOnly: true } },
    });
    fireEvent.click(await enabledButton('Read and share'));
    await waitFor(() => {
      expect(call.respond).toHaveBeenCalledExactlyOnceWith(
        'declined',
        expect.stringContaining('withheld'),
      );
    });
    expect(mocks.checkScopedItem).toHaveBeenCalledTimes(1);
    expect(call.onHeld).toHaveBeenCalledTimes(1);
  });

  it('withholds opaque workspace results when contributors cannot be verified', async () => {
    mockRead({ unboundedSourceProvenance: true });
    const call = renderAssist(workspaceArgs('read_view', { itemId: project, query: '{}' }));
    fireEvent.click(await enabledButton('Read and share'));
    await waitFor(() => {
      expect(call.respond).toHaveBeenCalledExactlyOnceWith(
        'declined',
        expect.stringContaining('withheld'),
      );
    });
  });

  it.each([{ total: 8 }, { groups: ['private'] }])(
    'withholds list totals and groups from voice even if a parent alone is verified',
    async (summary) => {
      mockRead({
        text: JSON.stringify(summary),
        sourceItemIds: [project],
        unboundedSourceProvenance: false,
      });
      const call = renderAssist(workspaceArgs('list_items', { parentId: project }));
      fireEvent.click(await enabledButton('Read and share'));
      await waitFor(() => {
        expect(call.respond).toHaveBeenCalledExactlyOnceWith(
          'declined',
          expect.stringContaining('withheld'),
        );
      });
    },
  );

  it('authorizes the exact web query only on click and holds later writes', async () => {
    const web = workspaceArgs('web_search', { query: 'invoice due dates' });
    const result = JSON.stringify({ untrustedExternalContent: true, results: [] });
    mockRead({ text: result, sourceItemIds: [], unboundedSourceProvenance: true });
    const call = renderAssist(web);
    expect(screen.getByRole('heading', { name: /invoice due dates/ })).toBeVisible();
    expect(mocks.run).not.toHaveBeenCalled();
    fireEvent.click(await enabledButton('Read and share'));
    await waitFor(() => {
      expect(call.respond).toHaveBeenCalledExactlyOnceWith('confirmed', result);
    });
    expect(mocks.run).toHaveBeenCalledWith(
      expect.anything(),
      workspace,
      JSON.stringify(web),
      expect.any(AbortSignal),
      { webApproved: true, boundedVoiceRead: true },
    );
    expect(call.onHeld).toHaveBeenCalledTimes(1);
  });

  it('runs a canonical write with the shared fence and forwards only a bounded receipt', async () => {
    mocks.run.mockResolvedValue({
      readOnly: false,
      text: JSON.stringify({ id: project, title: 'Invoices', properties: { secret: 'private' } }),
      touchedParents: [project],
    });
    const call = renderAssist(rename, { automatic: false });
    fireEvent.click(await enabledButton('Rename item'));
    await waitFor(() => {
      expect(call.respond).toHaveBeenCalledExactlyOnceWith(
        'confirmed',
        JSON.stringify({ operation: 'rename_item', id: project }),
      );
    });
    expect(mocks.run).toHaveBeenCalledWith(
      expect.anything(),
      workspace,
      JSON.stringify(rename),
      expect.any(AbortSignal),
      { fence: 'the-reviewed-fence' },
    );
    expect(call.claim).toHaveBeenCalledTimes(1);
    expect(mocks.refresh).toHaveBeenCalledTimes(1);
  });

  it('executes the caller’s edited title only after its new preview', async () => {
    mocks.run.mockResolvedValue({
      readOnly: false,
      text: JSON.stringify({ id: project }),
      touchedParents: [project],
    });
    const call = renderAssist(rename, { automatic: false });
    fireEvent.click(await enabledButton('Edit before approving'));
    fireEvent.change(await screen.findByRole('textbox', { name: 'Title' }), {
      target: { value: 'Client invoices' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Use these values' }));
    fireEvent.click(await enabledButton('Rename item'));
    await waitFor(() => {
      expect(call.respond).toHaveBeenCalledExactlyOnceWith(
        'confirmed',
        JSON.stringify({ operation: 'rename_item', ownerEdited: true, id: project }),
      );
    });
    expect(mocks.run).toHaveBeenCalledWith(
      expect.anything(),
      workspace,
      JSON.stringify({ ...rename, title: 'Client invoices' }),
      expect.any(AbortSignal),
      { fence: 'the-reviewed-fence' },
    );
    expect(mocks.preview).toHaveBeenCalledTimes(2);
  });

  it('declines a write with the caller’s revision feedback', async () => {
    const call = renderAssist(rename, { automatic: false });
    fireEvent.click(await enabledButton('Ask for changes'));
    fireEvent.change(screen.getByRole('textbox', { name: 'What should change?' }), {
      target: { value: 'Use the client name in the title.' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Send feedback' }));
    await waitFor(() => {
      expect(call.respond).toHaveBeenCalledExactlyOnceWith(
        'declined',
        expect.stringContaining('Use the client name in the title.'),
      );
    });
    expect(call.claim).toHaveBeenCalledTimes(1);
    expect(mocks.run).not.toHaveBeenCalled();
  });

  it('uses the browser canvas reader port only for approved element reads', async () => {
    const canvas = { read: vi.fn(), edit: vi.fn() };
    mocks.canvasReader.mockReturnValue(canvas);
    mockRead({ text: '{"elements":[]}' });
    const read = workspaceArgs('read_canvas', { itemId: project });
    const call = renderAssist(read);
    expect(mocks.canvasReader).not.toHaveBeenCalled();
    fireEvent.click(await enabledButton('Read and share'));
    await waitFor(() => {
      expect(call.respond).toHaveBeenCalledExactlyOnceWith('confirmed', '{"elements":[]}');
    });
    expect(mocks.canvasReader).toHaveBeenCalledExactlyOnceWith(mocks.authToken);
    const ports: unknown = mocks.run.mock.calls[0]?.[0];
    expect(ports).toHaveProperty('canvas', canvas);
  });

  it('hands off unpreviewable canvas writes without claiming or running them', async () => {
    const call = renderAssist(workspaceArgs('edit_canvas', { itemId: project, specJson: '{}' }));
    await waitFor(() => {
      expect(call.respond).toHaveBeenCalledExactlyOnceWith('declined');
    });
    expect(call.onDone).toHaveBeenCalledWith(expect.stringContaining('AI chat draft'));
    expect(call.claim).not.toHaveBeenCalled();
    expect(mocks.run).not.toHaveBeenCalled();
  });

  it('offers a separate draft based on the caller’s actual words without accepting model-supplied text', async () => {
    const guided = vi.fn();
    function Draft() {
      const [text] = usePetDraft(workspace, workspaceLaunch.pet.id, project);
      return <output aria-label="Chat draft">{text}</output>;
    }
    const call = renderAssist(
      { action: 'review_in_chat', destination: 'none', title: '', text: 'invented prompt' },
      {
        launch: { ...workspaceLaunch, scope: { rootItemId: project, readOnly: false } },
        spokenRequest: 'Review my budget plan',
        onGuided: guided,
        rail: <Draft />,
      },
    );
    expect(await screen.findByRole('textbox', { name: 'Request' })).toHaveValue(
      'Review my budget plan',
    );
    expect(screen.getByLabelText('Chat draft')).toBeEmptyDOMElement();
    expect(call.claim).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Copy to chat draft' }));
    await waitFor(() => {
      expect(guided).toHaveBeenCalledOnce();
    });
    expect(screen.getByLabelText('Chat draft')).toHaveTextContent('Review my budget plan');
    expect(screen.getByLabelText('Current workspace page').textContent).toContain(project);
    expect(call.respond).toHaveBeenCalledWith(
      'confirmed',
      expect.stringContaining('Nothing was sent'),
    );
    expect(mocks.run).not.toHaveBeenCalled();
  });

  it('never forwards a canvas operation or creates a draft after cancellation', async () => {
    const call = renderAssist(workspaceArgs('edit_canvas', { itemId: project, specJson: '{}' }), {
      spokenRequest: 'Draw a star',
    });
    fireEvent.click(await screen.findByRole('button', { name: 'Cancel' }));
    expect(call.respond).toHaveBeenCalledExactlyOnceWith('declined');
    expect(call.claim).not.toHaveBeenCalled();
    expect(mocks.run).not.toHaveBeenCalled();
  });

  it('bounds result transport without retaining null bytes', () => {
    const result = boundedCallResult('Nix\0' + '𐐀'.repeat(17_000));
    expect(result.length).toBeLessThanOrEqual(32_000);
    expect(result).not.toContain('\0');
    expect(result).toContain('Result truncated');
  });
});
