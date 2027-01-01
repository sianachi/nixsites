import { useSessionStore } from '@nix/web-foundation/lib/session-store';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import {
  Diagnostics,
  Editor,
  LongReply,
  Missing,
  Reader,
  Streaming,
  Thread,
} from '../../../pets/chat/chat-view.stories';

const chatId = '11111111-1111-4111-8111-111111111111';

describe('saved conversation notes', () => {
  it('copies only diagnostic metadata after the user reviews and confirms', async () => {
    const user = userEvent.setup();
    const writeText = vi.spyOn(navigator.clipboard, 'writeText').mockResolvedValue(undefined);
    render(Diagnostics.render());
    const review = await screen.findByRole('button', { name: 'Review diagnostics' });
    await user.click(review);
    let dialog = within(await screen.findByRole('dialog', { name: 'Share AI diagnostics' }));
    expect(dialog.getByText(/"requestId"/)).toHaveTextContent('pets.turn_failed');
    expect(dialog.queryByText('The provider could not answer.')).toBeNull();
    expect(writeText).not.toHaveBeenCalled();
    await user.click(dialog.getByRole('button', { name: 'Cancel' }));
    expect(writeText).not.toHaveBeenCalled();

    await user.click(review);
    dialog = within(await screen.findByRole('dialog', { name: 'Share AI diagnostics' }));
    await user.click(dialog.getByRole('button', { name: 'Copy diagnostics' }));
    expect(await dialog.findByRole('status')).toHaveTextContent('Diagnostics copied.');
    expect(writeText).toHaveBeenCalledOnce();
    expect(writeText.mock.calls[0]?.[0]).toContain('pets.turn_failed');
    expect(writeText.mock.calls[0]?.[0]).not.toContain('The provider could not answer.');
    writeText.mockRestore();
  });

  it('keeps a late write from another account out of the shared chat', async () => {
    const before = useSessionStore.getState();
    const signIn = (subject: string) => {
      before.signInSucceeded({ subject, name: subject, email: null });
    };
    const composer = () => screen.findByRole('textbox', { name: 'Message' });
    try {
      signIn('alice');
      const first = render(Editor.render());
      fireEvent.change(await composer(), { target: { value: 'draft for Alice' } });
      first.unmount();
      const staleTab = render(Editor.render());
      expect(await composer()).toHaveValue('draft for Alice');
      signIn('bob');
      fireEvent.change(await composer(), { target: { value: 'last edit from Alice' } });
      staleTab.unmount();
      const next = render(Editor.render());
      expect(await composer()).toHaveValue('');
      next.unmount();
    } finally {
      useSessionStore.setState(before);
      localStorage.clear();
    }
  });

  it('shows persisted messages and a composer when Core permits sending', async () => {
    render(Editor.render());
    expect(await screen.findByText(/Research and planning share a priority/)).toBeVisible();
    expect(screen.getByRole('textbox', { name: 'Message' })).toBeVisible();
    expect(screen.getByRole('button', { name: 'Send' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Using: Research' })).toBeVisible();
    expect(screen.getByRole('button', { name: 'Save insight as note' })).toBeVisible();
  });
  it('keeps the transcript readable without exposing editor controls to a reader', async () => {
    render(Reader.render());
    expect(await screen.findByText(/Research and planning share a priority/)).toBeVisible();
    expect(screen.queryByRole('textbox', { name: 'Message' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /^Using: / })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Send' })).not.toBeInTheDocument();
  });
  it('anchors the viewport on the streaming reply, not the saved message before it', async () => {
    render(Streaming.render());
    await screen.findByText(/Drafting the plan/);
    const anchors = document.querySelectorAll('[data-pet-latest-message]');
    expect(anchors).toHaveLength(1);
    expect(anchors[0]?.tagName).toBe('ARTICLE');
  });
  it('previews the complete long reply when saving an insight', async () => {
    render(LongReply.render());
    const save = await screen.findByRole('button', { name: 'Save insight as note' });
    fireEvent.click(save);
    expect(await screen.findByRole('textbox', { name: 'Insight content' })).toHaveValue(
      'a'.repeat(6000) + ' Final conclusion.',
    );
  });
  it('names the workspaces each reply was answered from', async () => {
    render(Editor.render());
    expect(await screen.findByText('Answered from Research')).toBeVisible();
  });
  it('opens the save form under the reply it keeps, with a destination already chosen', async () => {
    render(Editor.render());
    fireEvent.click(await screen.findByRole('button', { name: 'Save insight as note' }));
    const form = await screen.findByRole('region', { name: 'Save insight as note' });
    expect(form.closest('article')).not.toBeNull();
    expect(
      await screen.findByRole('combobox', { name: 'Insight destination workspace' }),
    ).toHaveValue('11111111-1111-4111-8111-111111111111');
    expect(await screen.findByRole('button', { name: 'Save to Research' })).toBeDisabled();
    fireEvent.click(
      screen.getByRole('checkbox', { name: 'I confirm this destination and its sharing' }),
    );
    expect(screen.getByRole('button', { name: 'Save to Research' })).toBeEnabled();
  });
});

describe('chat view enrichments', () => {
  it('puts a divider before the first message of each day', async () => {
    render(Thread.render());
    await screen.findByText('Draft the plan');
    expect(screen.getAllByRole('separator')).toHaveLength(2);
  });

  it('finds text, counts the matches and steps with Enter', async () => {
    const user = userEvent.setup();
    render(Thread.render());
    await screen.findByText('Draft the plan');
    await user.click(screen.getByRole('button', { name: 'Find in conversation' }));
    const find = screen.getByRole('searchbox', { name: 'Find in conversation' });
    await user.type(find, 'plan');
    // The matches are read from the drawn messages a frame after typing.
    expect(await screen.findByText('1 of 2')).toBeVisible();
    await user.type(find, '{Enter}');
    expect(screen.getByText('2 of 2')).toBeVisible();
    await user.keyboard('{Escape}');
    expect(screen.queryByRole('searchbox', { name: 'Find in conversation' })).toBeNull();
  });

  it('loads your message into the box to edit, never sending', async () => {
    const user = userEvent.setup();
    render(Thread.render());
    await screen.findByText('Draft the plan');
    await user.click(screen.getByRole('button', { name: 'Edit and resend' }));
    expect(screen.getByRole('textbox', { name: 'Message' })).toHaveValue('Draft the plan');
  });

  it('offers follow-up chips under the latest reply that only fill the box', async () => {
    const user = userEvent.setup();
    render(LongReply.render());
    await user.click(await screen.findByRole('button', { name: 'Summarise this' }));
    expect(screen.getByRole('textbox', { name: 'Message' })).toHaveValue('Summarise this');
  });

  it('keeps an unsent draft across a reload and clears it on an empty box', async () => {
    const user = userEvent.setup();
    const first = render(Editor.render());
    await user.type(await screen.findByRole('textbox', { name: 'Message' }), 'half a thought');
    first.unmount();
    render(Editor.render());
    await waitFor(() =>
      expect(screen.getByRole('textbox', { name: 'Message' })).toHaveValue('half a thought'),
    );
    await user.clear(screen.getByRole('textbox', { name: 'Message' }));
    expect(localStorage.getItem(`nix.chat.draft:${chatId}`)).toBeNull();
  });

  it('does not say the conversation failed to load when the setup flow starts', async () => {
    render(Missing.render());
    await waitFor(() => expect(document.body).toHaveTextContent(/./));
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(screen.queryByText('The conversation could not be loaded.')).toBeNull();
  });
});
