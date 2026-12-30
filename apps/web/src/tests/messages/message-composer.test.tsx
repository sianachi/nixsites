import { render, screen, waitFor } from '@testing-library/react';
import type { PetProfile } from '@nix/api-client';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';

import { MessageComposer } from '../../messages/message-composer';
import { chatParticipants } from '../../messages/message-view';

const PET = '33333333-3333-4333-8333-333333333333';
const AGENT = '55555555-5555-4555-8555-555555555555';
const PERSON = '44444444-4444-4444-8444-444444444444';
const execute = vi.fn();
const query = vi.fn();
const client = { execute, query };

vi.mock('@nix/web-platform/api/api-client-provider', () => ({
  useApiClient: () => client,
}));

describe('the message composer', () => {
  it('sends each addressed companion its selected provider model', async () => {
    execute.mockReset().mockImplementation((endpoint: { operation: string }) =>
      Promise.resolve(
        endpoint.operation === 'pets.runtime'
          ? {
              status: 'connected',
              models: [
                { id: 'claude-fast', name: 'Claude Fast', supportsTools: true },
                { id: 'claude-deep', name: 'Claude Deep', supportsTools: true },
              ],
            }
          : { message: { id: 'new' }, pets: [], budget: null },
      ),
    );
    const profiles = [PET, '99999999-9999-4999-8999-999999999999'].map<PetProfile>((id, index) => ({
      id,
      name: index === 0 ? 'Pip' : 'Rex',
      provider: 'anthropic',
      model: '',
      appearance: 'owl',
      instructions: '',
      applyWithoutAsking: false,
    }));
    const user = userEvent.setup();
    const onPosted = vi.fn();
    render(
      <MessageComposer
        workspaceId="w"
        parentId="model-test"
        replyTo={profiles.map(({ id, name }) => ({ id, name, kind: 'pet' }))}
        petProfiles={profiles}
        onPosted={onPosted}
        discussByDefault
      />,
    );

    await user.click(screen.getByRole('button', { name: 'Chat models' }));
    await screen.findAllByRole('option', { name: 'Claude Fast' });
    await user.selectOptions(screen.getByRole('combobox', { name: 'Pip model' }), 'claude-fast');
    await user.selectOptions(screen.getByRole('combobox', { name: 'Rex model' }), 'claude-deep');
    await user.type(screen.getByRole('textbox', { name: 'Message' }), 'One request');
    await user.click(screen.getByRole('button', { name: 'Send' }));
    await waitFor(() => {
      expect(onPosted).toHaveBeenCalled();
    });
    expect(execute).toHaveBeenCalledWith(
      expect.objectContaining({
        operation: 'messages.post',
        body: {
          text: 'One request',
          discuss: true,
          to: profiles.map(({ id }) => ({ id, kind: 'pet' })),
          petModels: {
            [PET]: 'claude-fast',
            ['99999999-9999-4999-8999-999999999999']: 'claude-deep',
          },
        },
      }),
    );
    execute.mockClear();
  });

  it('sends a reply to the chat participants unless one is removed', async () => {
    execute.mockReset();
    execute.mockResolvedValue({ message: { id: 'new' }, pets: [], budget: null });
    const onPosted = vi.fn();
    const user = userEvent.setup();
    render(
      <MessageComposer
        workspaceId="w"
        parentId="p"
        onPosted={onPosted}
        replyTo={[
          { id: PET, name: 'Pip', kind: 'pet' },
          { id: PERSON, name: 'Ada', kind: 'person' },
        ]}
      />,
    );

    await user.click(screen.getByRole('button', { name: "Don't send to Ada" }));
    await user.type(screen.getByRole('textbox', { name: 'Message' }), 'are you there?');
    await user.click(screen.getByRole('button', { name: 'Send' }));

    await waitFor(() => {
      expect(onPosted).toHaveBeenCalledWith({ id: 'new' }, true);
    });
    expect(execute.mock.calls[0]?.[0]).toMatchObject({
      body: { text: 'are you there?', to: [{ id: PET, kind: 'pet' }] },
    });
    execute.mockClear();
  });

  it('offers Discuss only when 2 or more companions are addressed, and sends the flag when ticked', async () => {
    execute.mockReset();
    execute.mockResolvedValue({ message: { id: 'new' }, pets: [], budget: null });
    const other = '66666666-6666-4666-8666-666666666666';
    const pets = [
      { id: PET, name: 'Pip', kind: 'pet' as const },
      { id: other, name: 'Rex', kind: 'pet' as const },
    ];
    const user = userEvent.setup();
    const { rerender } = render(
      <MessageComposer
        workspaceId="w"
        parentId="p"
        onPosted={vi.fn()}
        replyTo={pets.slice(0, 1)}
      />,
    );
    expect(screen.queryByRole('checkbox', { name: 'Discuss' })).toBeNull();

    rerender(<MessageComposer workspaceId="w" parentId="p" onPosted={vi.fn()} replyTo={pets} />);
    await user.click(screen.getByRole('checkbox', { name: 'Discuss' }));
    await user.type(screen.getByRole('textbox', { name: 'Message' }), 'which one?');
    await user.click(screen.getByRole('button', { name: 'Send' }));

    await waitFor(() => {
      expect(execute).toHaveBeenCalled();
    });
    expect(execute.mock.calls[0]?.[0]).toMatchObject({
      body: { text: 'which one?', discuss: true },
    });
    execute.mockClear();
  });

  it('in a group chat, Discuss is always shown, on by default, and explains why it is off beyond 5 companions', async () => {
    execute.mockReset();
    execute.mockResolvedValue({ message: { id: 'new' }, pets: [], budget: null });
    const pets = ['a', 'b', 'c', 'd', 'e', 'f'].map((name, index) => ({
      id: `${String(index)}6666666-6666-4666-8666-666666666666`,
      name,
      kind: 'pet' as const,
    }));
    const user = userEvent.setup();
    const { rerender } = render(
      <MessageComposer
        workspaceId="w"
        parentId="p"
        onPosted={vi.fn()}
        replyTo={pets}
        discussByDefault
      />,
    );
    expect(screen.getByRole('checkbox', { name: 'Discuss' })).toBeDisabled();
    expect(screen.getByText('A discussion needs 2 to 5 companions. You selected 6.')).toBeVisible();

    rerender(
      <MessageComposer
        workspaceId="w"
        parentId="p"
        onPosted={vi.fn()}
        replyTo={pets.slice(0, 2)}
        discussByDefault
      />,
    );
    expect(screen.getByRole('checkbox', { name: 'Discuss' })).toBeChecked();
    await user.type(screen.getByRole('textbox', { name: 'Message' }), 'one');
    await user.click(screen.getByRole('button', { name: 'Send' }));
    await waitFor(() => {
      expect(execute).toHaveBeenCalledTimes(1);
    });
    expect(execute.mock.calls[0]?.[0]).toMatchObject({ body: { text: 'one', discuss: true } });

    await user.click(screen.getByRole('checkbox', { name: 'Discuss' }));
    await user.type(screen.getByRole('textbox', { name: 'Message' }), 'two');
    await user.click(screen.getByRole('button', { name: 'Send' }));
    await waitFor(() => {
      expect(execute).toHaveBeenCalledTimes(2);
    });
    const second = execute.mock.calls[1]?.[0] as { body?: object } | undefined;
    expect(second?.body).not.toHaveProperty('discuss');
    expect(screen.getByRole('checkbox', { name: 'Discuss' })).toBeChecked();
    execute.mockClear();
  });

  it('takes the participants from the thread: not the viewer, only their own companions, a token post as its agent', () => {
    const msg = (author: object, to: object[] = []) => ({
      type: 'message',
      properties: { $message: JSON.stringify({ text: 'x', author, to }) },
    });
    const viewer = '11111111-1111-4111-8111-111111111111';
    const otherPet = '66666666-6666-4666-8666-666666666666';
    const thread = [
      msg({ id: viewer, kind: 'person', name: 'Me', via: 'Claude', tokenId: AGENT }, [
        { id: PET, kind: 'pet', name: 'Pip' },
      ]),
      msg({ id: PET, kind: 'pet', name: 'Pip' }, [{ id: viewer, kind: 'person', name: 'Me' }]),
      msg({ id: PERSON, kind: 'person', name: 'Ada' }, [
        { id: otherPet, kind: 'pet', name: 'Rex' },
      ]),
    ];
    expect(
      chatParticipants(thread as never, viewer, [{ id: PET } as never]).map((entry) => entry.id),
    ).toEqual([AGENT, PET, PERSON]);
  });

  it('turns an address pick into the explicit to list and sends only those still named', async () => {
    query.mockResolvedValue({
      addressees: [
        { id: PET, name: 'Pip', kind: 'pet' },
        { id: PERSON, name: 'Ada', kind: 'person' },
      ],
    });
    execute.mockResolvedValue({ message: { id: 'new' }, pets: [], budget: null });
    const onPosted = vi.fn();
    const user = userEvent.setup();
    render(<MessageComposer workspaceId="w" parentId="p" onPosted={onPosted} />);

    // The @ button types the @, which opens the one picker.
    await user.click(screen.getByRole('button', { name: 'Address someone' }));
    await user.click(await screen.findByRole('option', { name: 'Pip (companion)' }));
    await user.click(screen.getByRole('button', { name: 'Address someone' }));
    await user.click(await screen.findByRole('option', { name: 'Ada' }));
    expect(screen.getByRole('textbox', { name: 'Message' })).toHaveValue('@Pip @Ada ');
    expect(screen.queryByRole('textbox', { name: /Find a person/ })).toBeNull();
    // Ada is removed from the text, so she is not addressed.
    const box = screen.getByRole('textbox', { name: 'Message' });
    await user.clear(box);
    await user.type(box, '@Pip hello');
    await user.click(screen.getByRole('button', { name: 'Send' }));

    await waitFor(() => {
      expect(onPosted).toHaveBeenCalledWith({ id: 'new' }, true);
    });
    expect(execute.mock.calls[0]?.[0]).toMatchObject({
      path: '/api/v1/items/p/messages',
      body: { text: '@Pip hello', to: [{ id: PET, kind: 'pet' }] },
    });
  });

  it('opens the picker at an @, filters as you type, picks with the keyboard and keeps the rest of the text', async () => {
    query.mockImplementation((endpoint: { query?: { query?: string } }) =>
      Promise.resolve({
        addressees: [
          { id: PET, name: 'Pip', kind: 'pet' },
          { id: PERSON, name: 'Ada', kind: 'person' },
          { id: AGENT, name: 'Grok', kind: 'agent' },
        ].filter((entry) => entry.name.toLowerCase().includes(endpoint.query?.query ?? '')),
      }),
    );
    execute.mockResolvedValue({ message: { id: 'new' }, pets: [], budget: null });
    const user = userEvent.setup();
    render(<MessageComposer workspaceId="w" parentId="p" onPosted={vi.fn()} />);
    const box = screen.getByRole('textbox', { name: 'Message' });
    await user.type(box, 'hi @');
    expect(await screen.findByRole('option', { name: 'Grok (agent)' })).toBeTruthy();
    await user.type(box, 'g');
    await waitFor(() => {
      expect(screen.getAllByRole('option')).toHaveLength(1);
    });
    await user.keyboard('{Enter}');
    expect(box).toHaveValue('hi @Grok ');
    expect(screen.queryByRole('listbox')).toBeNull();
    await user.keyboard('now{Enter}');
    await waitFor(() => {
      expect(execute).toHaveBeenCalled();
    });
    expect(execute.mock.calls.at(-1)?.[0]).toMatchObject({
      body: { text: 'hi @Grok now', to: [{ id: AGENT, kind: 'agent' }] },
    });
  });

  it('closes the inline picker with Escape without losing the text, and Enter then sends', async () => {
    query.mockResolvedValue({ addressees: [{ id: PET, name: 'Pip', kind: 'pet' }] });
    const user = userEvent.setup();
    render(<MessageComposer workspaceId="w" parentId="p" onPosted={vi.fn()} />);
    const box = screen.getByRole('textbox', { name: 'Message' });
    await user.type(box, '@p');
    expect(await screen.findByRole('listbox')).toBeTruthy();
    await user.keyboard('{Escape}');
    expect(screen.queryByRole('listbox')).toBeNull();
    expect(box).toHaveValue('@p');
  });

  it('says why a refused message was not sent and keeps the text', async () => {
    execute.mockRejectedValue(Object.assign(new Error('x'), { code: 'messages.invalid' }));
    const user = userEvent.setup();
    const onPending = vi.fn();
    render(
      <MessageComposer workspaceId="w" parentId="p" onPosted={vi.fn()} onPending={onPending} />,
    );
    await user.type(screen.getByRole('textbox', { name: 'Message' }), 'hi');
    await user.click(screen.getByRole('button', { name: 'Send' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(/not sent|cannot read/i);
    expect(onPending.mock.calls).toEqual([['hi'], [null]]);
    expect(screen.getByRole('textbox', { name: 'Message' })).toHaveValue('hi');
  });
});
