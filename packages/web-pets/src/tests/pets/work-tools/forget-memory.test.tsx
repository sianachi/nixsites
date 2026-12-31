import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ForgetMemory } from '../../../pets/work-tools/forget-memory';

const client = vi.hoisted(() => ({ query: vi.fn(), execute: vi.fn() }));
vi.mock('@nix/web-platform/api/api-client-provider', () => ({ useApiClient: () => client }));

const memory = (text: string, id: string) => ({ id, text, createdAt: '2026-10-29T00:00:00.000Z' });

describe('forgetting a memory from the chat', () => {
  beforeEach(() => {
    vi.resetAllMocks();
  });
  const text = 'Lives in London.';
  const original = JSON.stringify({ remembered: text, memoryId: 'a' });
  it('asks for review when the wording changed, even when another fact has the old wording', async () => {
    client.query.mockResolvedValue({
      revision: 4,
      settings: { memories: [memory('Lives in Oslo.', 'a'), memory(text, 'b')] },
    });
    render(<ForgetMemory result={original} />);
    await userEvent.setup().click(screen.getByRole('button', { name: 'Undo: ' + text }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Lives in Oslo.');
    expect(client.execute).not.toHaveBeenCalled();
  });

  it('does not claim success when a save still contains this ID', async () => {
    const settings = { memories: [memory(text, 'a'), memory(text, 'b')] };
    client.query.mockResolvedValue({ revision: 4, settings });
    client.execute.mockResolvedValue({ revision: 5, settings });
    render(<ForgetMemory result={original} />);
    await userEvent.setup().click(screen.getByRole('button', { name: 'Undo: ' + text }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Memory');
    expect(client.execute.mock.calls[0]?.[0]).toMatchObject({
      body: { settings: { memories: [memory(text, 'b')] } },
    });
  });

  it('refuses ambiguous text-only Undo from older messages', async () => {
    client.query.mockResolvedValue({
      revision: 4,
      settings: { memories: [memory(text, 'a'), memory(text, 'b')] },
    });
    render(<ForgetMemory result={JSON.stringify({ remembered: text })} />);
    await userEvent.setup().click(screen.getByRole('button', { name: 'Undo: ' + text }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Memory');
    expect(client.execute).not.toHaveBeenCalled();
  });

  it('drops that fact only, at the revision it read', async () => {
    client.query.mockResolvedValue({
      revision: 4,
      settings: {
        enabled: true,
        activePetId: null,
        profiles: [],
        inlineWriting: false,
        memories: [
          memory('Works in London.', '55555555-5555-4555-8555-555555555555'),
          memory('Prefers metric units.', '66666666-6666-4666-8666-666666666666'),
        ],
        memoryMode: 'always',
      },
    });
    client.execute.mockResolvedValue({
      revision: 5,
      settings: { memories: [memory('Works in London.', '55555555-5555-4555-8555-555555555555')] },
    });
    render(<ForgetMemory result={JSON.stringify({ remembered: 'Prefers metric units.' })} />);

    await userEvent
      .setup()
      .click(screen.getByRole('button', { name: 'Undo: Prefers metric units.' }));

    const saved = client.execute.mock.calls[0]?.[0] as {
      body: { expectedRevision: number; settings: { memories: { text: string }[] } };
    };
    expect(saved.body.expectedRevision).toBe(4);
    expect(saved.body.settings.memories.map((entry) => entry.text)).toEqual(['Works in London.']);
    expect(await screen.findByRole('button', { name: 'Forgotten' })).toBeDisabled();
  });

  it('offers nothing for a fact that was already known', () => {
    const { container } = render(
      <ForgetMemory
        result={JSON.stringify({ remembered: 'Works in London.', alreadyKnown: true })}
      />,
    );
    expect(container).toBeEmptyDOMElement();
  });
});
