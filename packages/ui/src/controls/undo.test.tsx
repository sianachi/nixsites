import { act, fireEvent, render, renderHook, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { ReactNode } from 'react';
import { describe, expect, it, vi } from 'vitest';

import { StatusLine, UndoProvider, useUndo } from './undo';
import { useFlash } from './use-flash';

function Harness({ onUndo }: { readonly onUndo: (n: number) => void }): ReactNode {
  const undo = useUndo();
  return (
    <>
      <button
        onClick={() => {
          undo.push('Removed A', () => {
            onUndo(1);
          });
          undo.push('Removed B', () => {
            onUndo(2);
          });
        }}
      >
        go
      </button>
      <input aria-label="field" />
      <input type="checkbox" aria-label="task" />
      <StatusLine />
    </>
  );
}

describe('undo history', () => {
  it('undoes newest first, one step at a time, and says so', async () => {
    const onUndo = vi.fn();
    const user = userEvent.setup();
    render(
      <UndoProvider>
        <Harness onUndo={onUndo} />
      </UndoProvider>,
    );
    expect(screen.queryByRole('button', { name: /undo/i })).toBeNull();
    await user.click(screen.getByText('go'));
    expect(screen.getByRole('status')).toHaveTextContent('Removed B');
    await user.click(screen.getByRole('button', { name: 'Undo (2)' }));
    expect(onUndo).toHaveBeenLastCalledWith(2);
    expect(screen.getByRole('status')).toHaveTextContent('Undid: Removed B');
    await user.click(screen.getByRole('button', { name: 'Undo' }));
    expect(onUndo).toHaveBeenLastCalledWith(1);
    // Nothing left: Undo stays where focus may be, but inert.
    expect(screen.getByRole('button', { name: 'Undo' })).toHaveAttribute('aria-disabled', 'true');
    await user.click(screen.getByRole('button', { name: 'Undo' }));
    expect(onUndo).toHaveBeenCalledTimes(2);
  });

  it('waits for acknowledgement, ignores repeated commands and retries a rejected inverse', async () => {
    let refuse!: (error: Error) => void;
    const first = new Promise<void>((_, reject) => {
      refuse = reject;
    });
    const restore = vi
      .fn<() => Promise<void>>()
      .mockReturnValueOnce(first)
      .mockResolvedValue(undefined);
    function Restore(): ReactNode {
      const { push } = useUndo();
      return (
        <>
          <button
            onClick={() => {
              push('Deleted A', restore);
            }}
          >
            Remove
          </button>
          <StatusLine />
        </>
      );
    }
    render(
      <UndoProvider>
        <Restore />
      </UndoProvider>,
    );
    fireEvent.click(screen.getByText('Remove'));
    fireEvent.click(screen.getByText('Undo'));
    expect(screen.getByRole('status')).toHaveTextContent('Undoing');
    expect(screen.getByText('Undo')).toHaveAttribute('aria-disabled', 'true');
    fireEvent.keyDown(document.body, { key: 'z', ctrlKey: true });
    expect(restore).toHaveBeenCalledTimes(1);
    await act(async () => {
      refuse(new Error('private network detail'));
      await Promise.resolve();
    });
    expect(screen.getByRole('status')).not.toHaveTextContent(/Undid|private network detail/);
    fireEvent.click(screen.getByRole('button', { name: 'Retry Undo' }));
    expect(await screen.findByText('Undid: Deleted A')).toBeVisible();
    expect(restore).toHaveBeenCalledTimes(2);
    expect(screen.getByText('Undo')).toHaveAttribute('aria-disabled', 'true');
  });

  it('keeps a newer action when a previous inverse finishes', async () => {
    let finish!: () => void;
    const pending = new Promise<void>((resolve) => {
      finish = resolve;
    });
    const newer = vi.fn();
    const { result } = renderHook(() => useUndo(), { wrapper: UndoProvider });
    act(() => {
      result.current.push('First', () => pending);
      void result.current.undoLatest();
      result.current.push('Next', newer);
    });
    await act(async () => {
      finish();
      await pending;
    });
    expect(result.current.depth).toBe(1);
    await act(async () => {
      await result.current.undoLatest();
    });
    expect(newer).toHaveBeenCalledTimes(1);
    expect(result.current.depth).toBe(0);
  });

  it('Cmd/Ctrl+Z undoes outside text fields only', async () => {
    const onUndo = vi.fn();
    const user = userEvent.setup();
    render(
      <UndoProvider>
        <Harness onUndo={onUndo} />
      </UndoProvider>,
    );
    await user.click(screen.getByText('go'));
    await user.click(screen.getByLabelText('field'));
    await user.keyboard('{Control>}z{/Control}');
    expect(onUndo).not.toHaveBeenCalled();
    await user.click(screen.getByText('go'));
    await user.keyboard('{Control>}z{/Control}');
    expect(onUndo).toHaveBeenCalledTimes(1);
    expect(onUndo).toHaveBeenCalledWith(2);
    await user.click(screen.getByRole('checkbox', { name: 'task' }));
    await user.keyboard('{Meta>}z{/Meta}');
    expect(onUndo).toHaveBeenLastCalledWith(1);
  });

  it('goes away on its own, keeps the history, and comes back on the next undo', () => {
    vi.useFakeTimers();
    const onUndo = vi.fn();
    render(
      <UndoProvider>
        <Harness onUndo={onUndo} />
      </UndoProvider>,
    );
    act(() => {
      screen.getByText('go').click();
    });
    expect(screen.getByRole('button', { name: 'Undo (2)' })).toBeVisible();
    act(() => {
      vi.advanceTimersByTime(8000);
    });
    expect(screen.queryByRole('button', { name: /undo/i })).toBeNull();
    expect(screen.getByRole('status')).toBeEmptyDOMElement();

    fireEvent.keyDown(document.body, { key: 'z', ctrlKey: true });
    expect(onUndo).toHaveBeenCalledWith(2);
    expect(screen.getByRole('status')).toHaveTextContent('Undid: Removed B');
    expect(screen.getByRole('button', { name: 'Undo' })).toBeVisible();
    vi.useRealTimers();
  });

  it('goes after three seconds, keeping the history', () => {
    vi.useFakeTimers();
    const onUndo = vi.fn();
    render(
      <UndoProvider>
        <Harness onUndo={onUndo} />
      </UndoProvider>,
    );
    act(() => {
      screen.getByText('go').click();
    });
    act(() => {
      vi.advanceTimersByTime(2999);
    });
    expect(screen.getByRole('button', { name: 'Undo (2)' })).toBeVisible();
    act(() => {
      vi.advanceTimersByTime(1);
    });
    expect(screen.queryByRole('button', { name: /undo/i })).toBeNull();
    fireEvent.keyDown(document.body, { key: 'z', ctrlKey: true });
    expect(onUndo).toHaveBeenCalledTimes(1);
    vi.useRealTimers();
  });

  it('says a notice with its own action, which hides the line, and never takes focus', async () => {
    const user = userEvent.setup();
    const onOpen = vi.fn();
    function Notifier(): ReactNode {
      const { notify } = useUndo();
      return (
        <>
          <button
            onClick={() => {
              notify('Link copied', { label: 'Open', onAction: onOpen });
            }}
          >
            say
          </button>
          <StatusLine />
        </>
      );
    }
    render(
      <UndoProvider>
        <Notifier />
      </UndoProvider>,
    );
    await user.click(screen.getByText('say'));
    expect(screen.getByRole('status')).toHaveTextContent('Link copied');
    expect(screen.getByText('say')).toHaveFocus();
    await user.click(screen.getByRole('button', { name: 'Open' }));
    expect(onOpen).toHaveBeenCalledTimes(1);
    expect(screen.getByRole('status')).toBeEmptyDOMElement();
  });

  it('stays while a mouse is over it, then goes once the mouse leaves', () => {
    vi.useFakeTimers();
    render(
      <UndoProvider>
        <Harness onUndo={vi.fn()} />
      </UndoProvider>,
    );
    act(() => {
      screen.getByText('go').click();
    });
    const bar = screen.getByText('Removed B');
    fireEvent.pointerEnter(bar, { pointerType: 'mouse' });
    act(() => {
      vi.advanceTimersByTime(8000);
    });
    expect(screen.getByRole('button', { name: 'Undo (2)' })).toBeVisible();
    fireEvent.pointerLeave(bar, { pointerType: 'mouse' });
    act(() => {
      vi.advanceTimersByTime(500);
    });
    expect(screen.queryByRole('button', { name: /undo/i })).toBeNull();
    vi.useRealTimers();
  });

  it('goes after Undo is clicked even if the mouse stays on it', () => {
    vi.useFakeTimers();
    render(
      <UndoProvider>
        <Harness onUndo={vi.fn()} />
      </UndoProvider>,
    );
    fireEvent.click(screen.getByText('go'));
    fireEvent.pointerEnter(screen.getByText('Removed B'), { pointerType: 'mouse' });
    fireEvent.click(screen.getByRole('button', { name: 'Undo (2)' }));
    act(() => {
      vi.advanceTimersByTime(3000);
    });
    expect(screen.getByRole('status')).toBeEmptyDOMElement();
    vi.useRealTimers();
  });

  it('closes on request, keeping the history', async () => {
    const onUndo = vi.fn();
    const user = userEvent.setup();
    render(
      <UndoProvider>
        <Harness onUndo={onUndo} />
      </UndoProvider>,
    );
    await user.click(screen.getByText('go'));
    await user.click(screen.getByRole('button', { name: 'Dismiss message' }));
    expect(screen.getByRole('status')).toBeEmptyDOMElement();
    fireEvent.keyDown(document.body, { key: 'z', ctrlKey: true });
    expect(onUndo).toHaveBeenCalledWith(2);
  });

  it('push is a no-op without a provider', () => {
    const { result } = renderHook(() => useUndo());
    expect(() => {
      result.current.push('x', vi.fn());
    }).not.toThrow();
    expect(result.current.depth).toBe(0);
  });
});

describe('useFlash', () => {
  it('stays quiet on mount, then alternates a/b on each change', () => {
    const { result, rerender } = renderHook(({ t }) => useFlash(t), { initialProps: { t: 1 } });
    expect(result.current).toEqual({});
    rerender({ t: 2 });
    expect(result.current).toEqual({ 'data-flash': 'a' });
    rerender({ t: 3 });
    expect(result.current).toEqual({ 'data-flash': 'b' });
  });
});

describe('a notice about the same action', () => {
  it('keeps Undo when it lands right after the undo entry, not when it comes later', () => {
    vi.useFakeTimers();
    function Actions(): ReactNode {
      const { push, notify } = useUndo();
      return (
        <>
          <button
            onClick={() => {
              push('Changed Ada to viewer', vi.fn());
              notify('Member role changed.');
            }}
          >
            change
          </button>
          <button
            onClick={() => {
              notify('Link copied');
            }}
          >
            copy
          </button>
          <StatusLine />
        </>
      );
    }
    render(
      <UndoProvider>
        <Actions />
      </UndoProvider>,
    );
    fireEvent.click(screen.getByText('change'));
    expect(screen.getByRole('status')).toHaveTextContent('Member role changed.');
    expect(screen.getByRole('button', { name: 'Undo' })).toBeVisible();
    act(() => {
      vi.advanceTimersByTime(2000);
    });
    fireEvent.click(screen.getByText('copy'));
    expect(screen.queryByRole('button', { name: 'Undo' })).toBeNull();
    vi.useRealTimers();
  });
});
