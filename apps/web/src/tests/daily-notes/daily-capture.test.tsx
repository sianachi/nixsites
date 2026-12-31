import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { DailyCaptureDialog } from '../../daily-notes/daily-capture-dialog';

const io = vi.hoisted(() => ({
  query: vi.fn(),
  execute: vi.fn<(command: { path: string }) => Promise<{ itemId: string; created: boolean }>>(),
  append: vi.fn(),
}));
vi.mock('@nix/web-platform/api/api-client-provider', () => ({ useApiClient: () => io }));
vi.mock('@nix/companion', () => ({ createCompanionBodies: () => ({ append: io.append }) }));

beforeEach(() => {
  io.query.mockReset().mockResolvedValue({ rolloverHour: 0, template: '# Daily template' });
  io.execute.mockReset().mockResolvedValue({ itemId: 'daily-note', created: true });
  io.append.mockReset().mockResolvedValue(undefined);
});

function openCapture(): {
  user: ReturnType<typeof userEvent.setup>;
  close: ReturnType<typeof vi.fn>;
} {
  const close = vi.fn();
  render(
    <DailyCaptureDialog
      open
      workspaceId="workspace"
      onClose={close}
      onOpenItem={() => undefined}
    />,
  );
  return { user: userEvent.setup(), close };
}

describe('daily quick capture', () => {
  it('prepends the template only when it creates the note, preserving typed lines', async () => {
    const { user, close } = openCapture();
    await user.type(screen.getByRole('textbox'), 'First line{Enter}Second line');
    await user.click(screen.getByRole('button', { name: 'Add' }));
    await waitFor(() => {
      expect(io.append).toHaveBeenCalledWith(
        'daily-note',
        '# Daily template\n\nFirst line\n\nSecond line',
        expect.any(AbortSignal),
      );
      expect(close).toHaveBeenCalledOnce();
    });
  });

  it('appends to an existing note without inserting the template again', async () => {
    io.execute.mockResolvedValue({ itemId: 'daily-note', created: false });
    const { user } = openCapture();
    await user.type(screen.getByRole('textbox'), 'Another thought');
    await user.click(screen.getByRole('button', { name: 'Add' }));
    await waitFor(() => {
      expect(io.append).toHaveBeenCalledWith(
        'daily-note',
        'Another thought',
        expect.any(AbortSignal),
      );
    });
  });

  it('holds a 1am draft until the 4am rollover is known and the previous date is confirmed', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      vi.setSystemTime(new Date(2026, 11, 30, 1));
      io.query
        .mockRejectedValueOnce(new Error('Offline'))
        .mockResolvedValue({ rolloverHour: 4, template: 'Day log' });
      const { user } = openCapture();
      await user.type(screen.getByRole('textbox'), 'Late thought');
      await user.click(screen.getByRole('button', { name: 'Add' }));
      expect(await screen.findByRole('alert')).toHaveTextContent('Retry');
      expect(screen.getByRole('textbox')).toHaveValue('Late thought');
      vi.setSystemTime(new Date(2026, 11, 30, 5));
      await user.click(screen.getByRole('button', { name: 'Retry' }));
      expect(io.execute).not.toHaveBeenCalled();
      await user.click(await screen.findByRole('button', { name: 'Add to 2026-12-29' }));
      await waitFor(() => {
        expect(io.append).toHaveBeenCalledWith(
          'daily-note',
          'Day log\n\nLate thought',
          expect.any(AbortSignal),
        );
      });
      expect(io.execute.mock.calls[0]?.[0].path).toContain('2026-12-29');
    } finally {
      vi.useRealTimers();
    }
  });

  it('keeps the draft and explains a failed collaborative write', async () => {
    io.append.mockRejectedValue(new Error('Disconnected'));
    const { user, close } = openCapture();
    await user.type(screen.getByRole('textbox'), 'Keep this thought');
    await user.click(screen.getByRole('button', { name: 'Add' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Nothing was added');
    expect(screen.getByRole('textbox')).toHaveValue('Keep this thought');
    expect(screen.getByRole('button', { name: 'Add' })).toBeEnabled();
    expect(close).not.toHaveBeenCalled();
  });
});
