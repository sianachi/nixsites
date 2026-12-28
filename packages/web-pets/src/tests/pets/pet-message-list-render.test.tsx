import { nixSchema } from '@nix/editor-schema';
import { render, renderHook, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Profiler, type ReactElement } from 'react';
import { MemoryRouter } from 'react-router';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ConversationJobEntry } from '../../pets/conversation/conversation-jobs';
import { MessageList } from '../../pets/conversation/messages/message-list';
import { useReplyAnnouncer } from '../../pets/conversation/state/use-reply-announcer';
import { useStablePieces } from '../../pets/conversation/state/use-stable-pieces';

vi.mock('../../pets/work-tools/pet-work-tools', () => ({ PetWorkTools: () => null }));

const pet = { id: 'p', name: 'Cat', appearance: 'cat' } as never;
const settings = { enabled: false, activePetId: null, profiles: [], inlineWriting: false };
const noop = () => undefined;

/** A fresh message array each tick, as the watch endpoint delivers it: new objects, same text. */
function runtimeAt(tick: number) {
  const messages = Array.from({ length: 40 }, (_, index) => ({
    id: `m${String(index)}`,
    role: index % 2 === 0 ? 'user' : 'assistant',
    text:
      index % 2 === 0
        ? `Question ${String(index)}`
        : `Answer ${String(index)}\n\n- one\n- two\n- three\n\nDone.`,
  }));
  messages.push({
    id: 'turn:draft:1',
    role: 'assistant',
    text: `Streaming ${'word '.repeat(tick)}`,
  });
  return { state: 'thinking', status: 'connected', messages, tools: [] } as never as {
    messages: { id: string; role: string; text: string }[];
  };
}

function Tick({ tick }: { tick: number }): ReactElement {
  const runtime = runtimeAt(tick);
  const piecesBefore = useStablePieces(runtime.messages);
  return (
    <MemoryRouter>
      <MessageList
        client={{} as never}
        workspaceId="11111111-1111-4111-8111-111111111111"
        pet={pet}
        settings={settings}
        runtime={runtime as never}
        messages={runtime.messages as never}
        piecesBefore={piecesBefore}
        running
        busy={false}
        sending=""
        hasDraft
        approvalPending={false}
        workspaceAccess
        suggestions={[]}
        onPick={noop}
        onAsk={noop}
        setRuntime={noop}
        reportNeedsDecision={noop}
        applyWithoutAsking={false}
        applyExemptToolIds={[]}
        noteScope={undefined}
        editing={null}
        setEditing={noop}
        enterToSend
        resendTurn={noop}
        retryLastTurn={noop}
        onSaveInsight={noop}
      />
    </MemoryRouter>
  );
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe('message list while a reply streams', () => {
  it('rebuilds only the streaming reply on each update', () => {
    const build = vi.spyOn(nixSchema, 'nodeFromJSON');
    const view = render(
      <Profiler id="list" onRender={noop}>
        <Tick tick={0} />
      </Profiler>,
    );
    build.mockClear();
    for (let tick = 1; tick <= 10; tick += 1)
      view.rerender(
        <Profiler id="list" onRender={noop}>
          <Tick tick={tick} />
        </Profiler>,
      );
    // 41 messages (40 settled, one draft) over 10 updates. Before memoising: 3060 calls (every
    // reply rebuilt each time). Now only the draft's own nodes (6 per update) are built.
    expect(build.mock.calls.length).toBeLessThanOrEqual(10 * 6);
  });
});

describe('reply announcer', () => {
  const user = { id: 'u1', role: 'user', text: 'Hi' };
  const draft = { id: 'u1:draft:1', role: 'assistant', text: 'Hel' };
  const reply = { id: 'u1:assistant', role: 'assistant', text: 'Hello there' };
  const args = { petName: 'Cat', ready: true, approvalPending: false };

  it('speaks a finished reply once, never a draft, and not history already on screen', () => {
    const { result, rerender } = renderHook(
      (props: { messages: (typeof user)[] }) => useReplyAnnouncer({ ...args, ...props }),
      { initialProps: { messages: [user, { ...reply, id: 'old:assistant' }] } },
    );
    expect(result.current).toBe('');
    rerender({ messages: [user, reply, user, draft] });
    expect(result.current).toBe('Cat: Hello there');
    rerender({ messages: [user, reply, user, { ...draft, text: 'Hello again, a longer draft' }] });
    expect(result.current).toBe('Cat: Hello there');
  });
});

describe('message list turn error', () => {
  it('shows the error after the last message, with the reply actions only when idle', () => {
    const runtime = {
      state: 'error',
      status: 'connected',
      reason: 'It broke',
      messages: [
        { id: 'u1', role: 'user', text: 'Hi' },
        { id: 'u1:assistant', role: 'assistant', text: 'Hello' },
      ],
      tools: [],
    };
    render(
      <MemoryRouter>
        <MessageList
          client={{} as never}
          workspaceId="11111111-1111-4111-8111-111111111111"
          pet={pet}
          settings={settings}
          runtime={runtime as never}
          messages={runtime.messages as never}
          piecesBefore={[]}
          running={false}
          busy={false}
          sending=""
          hasDraft={false}
          approvalPending={false}
          workspaceAccess
          suggestions={[]}
          onPick={noop}
          onAsk={noop}
          setRuntime={noop}
          reportNeedsDecision={noop}
          applyWithoutAsking={false}
          applyExemptToolIds={[]}
          noteScope={undefined}
          editing={null}
          setEditing={noop}
          enterToSend
          resendTurn={noop}
          retryLastTurn={noop}
          onSaveInsight={noop}
        />
      </MemoryRouter>,
    );
    const alert = screen.getByRole('alert');
    expect(screen.getByText('Hello').compareDocumentPosition(alert)).toBe(
      Node.DOCUMENT_POSITION_FOLLOWING,
    );
    for (const name of ['Save as note', 'Regenerate', 'Edit message'])
      expect(screen.getAllByRole('button', { name })).toHaveLength(1);
  });

  it('keeps actions with the correct message in Chats and supports keyboard dismissal', async () => {
    const user = userEvent.setup();
    render(
      listElement(
        [
          { id: 'q', role: 'user', text: 'Can you help?' },
          { id: 'q:assistant', role: 'assistant', text: 'Of course.' },
        ],
        { running: false, sending: '', inChats: true },
      ),
    );
    const question = screen.getByRole('button', { name: 'Your message actions' });
    await user.click(question);
    expect(screen.getByRole('menuitem', { name: 'Edit message' })).toBeInTheDocument();
    expect(screen.queryByRole('menuitem', { name: 'Save as note' })).toBeNull();
    await user.keyboard('{Escape}');
    expect(question).toHaveFocus();
    await user.click(screen.getByRole('button', { name: 'Cat reply actions' }));
    expect(screen.getByRole('menuitem', { name: 'Save as note' })).toBeInTheDocument();
    expect(screen.getByRole('menuitem', { name: 'Regenerate' })).toBeInTheDocument();
    expect(screen.queryByRole('menuitem', { name: 'Edit message' })).toBeNull();
  });

  function renderList(
    messages: { id: string; role: string; text: string }[],
    props: { running: boolean; sending: string; jobEntries?: readonly ConversationJobEntry[] },
  ) {
    return render(listElement(messages, props));
  }

  function listElement(
    messages: { id: string; role: string; text: string }[],
    props: {
      running: boolean;
      sending: string;
      jobEntries?: readonly ConversationJobEntry[];
      inChats?: boolean;
    },
  ) {
    return (
      <MemoryRouter>
        <MessageList
          client={{} as never}
          workspaceId="11111111-1111-4111-8111-111111111111"
          pet={pet}
          settings={settings}
          runtime={
            { state: props.running ? 'thinking' : 'idle', status: 'connected', tools: [] } as never
          }
          messages={messages as never}
          piecesBefore={[]}
          inChats={props.inChats ?? false}
          running={props.running}
          busy={props.sending !== ''}
          sending={props.sending}
          hasDraft={false}
          approvalPending={false}
          workspaceAccess
          suggestions={[]}
          onPick={noop}
          onAsk={noop}
          setRuntime={noop}
          reportNeedsDecision={noop}
          applyWithoutAsking={false}
          applyExemptToolIds={[]}
          noteScope={undefined}
          editing={null}
          setEditing={noop}
          enterToSend
          resendTurn={noop}
          retryLastTurn={noop}
          onSaveInsight={noop}
          jobEntries={props.jobEntries}
        />
      </MemoryRouter>
    );
  }

  it('leaves finished work of an earlier conversation out of a new one, and keeps what still waits', () => {
    renderList([{ id: 'now', role: 'user', text: 'Fresh start' }], {
      running: false,
      sending: '',
      jobEntries: [
        { id: 'old-done', afterMessageId: 'gone', finished: true, content: 'Old finished work' },
        { id: 'old-waiting', afterMessageId: 'gone', finished: false, content: 'Still waiting' },
        { id: 'here', afterMessageId: 'now', finished: true, content: 'Work of this chat' },
      ],
    });
    expect(screen.queryByText('Old finished work')).toBeNull();
    expect(screen.getByText('Still waiting')).toBeTruthy();
    expect(screen.getByText('Work of this chat')).toBeTruthy();
  });

  it('shows a message being sent and the working line before the server answers', () => {
    renderList([], { running: false, sending: 'Hello there' });
    expect(screen.getByText('Hello there')).toBeTruthy();
    expect(screen.getByText(/Thinking…/)).toBeTruthy();
  });

  it('drops the sending row once the real message arrives, even when an earlier turn said the same', () => {
    const earlier = [
      { id: 'u0', role: 'user', text: 'Hello there' },
      { id: 'a0', role: 'assistant', text: 'Hi' },
    ];
    const props = { running: true, sending: 'Hello there' };
    const view = renderList(earlier, props);
    expect(screen.getAllByText('Hello there')).toHaveLength(2);
    view.rerender(
      listElement([...earlier, { id: 'req-1', role: 'user', text: 'Hello there' }], props),
    );
    expect(screen.getAllByText('Hello there')).toHaveLength(2);
    view.rerender(
      listElement([...earlier, { id: 'req-1', role: 'user', text: 'Hello there' }], {
        running: true,
        sending: '',
      }),
    );
    expect(screen.getAllByText('Hello there')).toHaveLength(2);
  });

  it('shows reasoning as the one muted line, never as a message', () => {
    renderList(
      [
        { id: 'u1', role: 'user', text: 'Hi' },
        { id: 'r:draft:reasoning:abc', role: 'assistant', text: 'Checking the notes' },
      ],
      { running: true, sending: '' },
    );
    expect(screen.getAllByText('Checking the notes')).toHaveLength(1);
    expect(screen.queryByText(/Thinking…/)).toBeNull();
    expect(screen.queryByRole('button', { name: 'Save as note' })).toBeNull();
  });
});
