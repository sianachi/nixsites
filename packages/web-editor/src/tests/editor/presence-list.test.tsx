import { act, render, renderHook, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import * as awarenessProtocol from 'y-protocols/awareness';
import * as Y from 'yjs';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { peerViewport, shareScroller, useFollow } from '../../editor/follow-viewport';
import { PresenceList } from '../../editor/presence-list';

/**
 * The roster's honesty: who is here now, read from awareness, with the viewer themself
 * excluded - a presence list that counts you is padding its numbers.
 */

const docs: Y.Doc[] = [];
const instances: awarenessProtocol.Awareness[] = [];

function makeAwareness(): awarenessProtocol.Awareness {
  const doc = new Y.Doc();
  docs.push(doc);
  const awareness = new awarenessProtocol.Awareness(doc);
  instances.push(awareness);
  return awareness;
}

/** Introduces a peer to `host` the way the wire does: an encoded awareness update. */
function joinPeer(host: awarenessProtocol.Awareness, name: string): awarenessProtocol.Awareness {
  const peer = makeAwareness();
  peer.setLocalStateField('user', { name, color: 'var(--color-accent-600)' });
  awarenessProtocol.applyAwarenessUpdate(
    host,
    awarenessProtocol.encodeAwarenessUpdate(peer, [peer.clientID]),
    'test',
  );
  return peer;
}

afterEach(() => {
  for (const awareness of instances.splice(0)) {
    awareness.destroy();
  }
  for (const doc of docs.splice(0)) {
    doc.destroy();
  }
});

describe('the presence list', () => {
  it('renders nothing when nobody else is here', () => {
    const awareness = makeAwareness();
    awareness.setLocalStateField('user', { name: 'Me', color: 'var(--color-accent-600)' });

    const { container } = render(<PresenceList awareness={awareness} />);

    expect(container).toBeEmptyDOMElement();
  });

  it('shows each peer as a quiet initials profile with their name, and announces the count politely', () => {
    const awareness = makeAwareness();
    awareness.setLocalStateField('user', { name: 'Me Myself', color: 'var(--color-accent-600)' });
    joinPeer(awareness, 'Ada Lovelace');
    joinPeer(awareness, 'Grace Hopper');

    render(<PresenceList awareness={awareness} />);

    const roster = screen.getByLabelText('2 people here');
    expect(roster).toHaveAttribute('aria-live', 'polite');
    expect(screen.getByLabelText('Ada Lovelace')).toHaveAttribute('title', 'Ada Lovelace');
    // The cursor colour is only the outline; the profile itself stays on the surface.
    expect(screen.getByLabelText('Grace Hopper').style.borderColor).toBe('var(--color-accent-600)');
    expect(screen.getByLabelText('Grace Hopper')).toHaveTextContent('GH');
    // The viewer is not in their own roster.
    expect(screen.queryByLabelText('Me Myself')).toBeNull();
  });

  it('collapses a crowd into a count instead of a wall of faces', () => {
    const awareness = makeAwareness();
    for (const name of ['One A', 'Two B', 'Three C', 'Four D', 'Five E', 'Six F']) {
      joinPeer(awareness, name);
    }

    render(<PresenceList awareness={awareness} />);

    expect(screen.getByLabelText('6 people here')).toHaveTextContent('+2');
  });

  it('updates when a peer leaves', () => {
    const awareness = makeAwareness();
    const ada = joinPeer(awareness, 'Ada Lovelace');

    render(<PresenceList awareness={awareness} />);
    expect(screen.getByLabelText('Ada Lovelace')).toBeInTheDocument();

    act(() => {
      awarenessProtocol.removeAwarenessStates(awareness, [ada.clientID], 'test');
    });

    expect(screen.queryByLabelText('Ada Lovelace')).toBeNull();
  });
});

function transmit(host: awarenessProtocol.Awareness, peer: awarenessProtocol.Awareness): void {
  awarenessProtocol.applyAwarenessUpdate(
    host,
    awarenessProtocol.encodeAwarenessUpdate(peer, [peer.clientID]),
    'test',
  );
}

describe('following a collaborator', () => {
  it('names the followed editor and keeps the rest of the room reachable', async () => {
    const user = userEvent.setup();
    const local = makeAwareness();
    const ada = joinPeer(local, 'Ada Lovelace');
    const grace = joinPeer(local, 'Grace Hopper');
    const select = vi.fn();
    render(<PresenceList awareness={local} follow={{ peer: ada.clientID, select }} />);
    await user.click(screen.getByRole('button', { name: 'Stop following Ada Lovelace' }));
    expect(select).toHaveBeenCalledWith(null);
    await user.click(screen.getByRole('button', { name: 'Presence options' }));
    await user.click(await screen.findByRole('menuitem', { name: 'Follow Grace Hopper' }));
    expect(select).toHaveBeenLastCalledWith(grace.clientID);
  });

  it('keeps cell labels current and limits untrusted presence to valid coordinates', () => {
    const local = makeAwareness();
    const peer = joinPeer(local, 'Ada');
    const follow = { peer: null, select: vi.fn() };
    render(<PresenceList awareness={local} follow={follow} />);
    act(() => {
      peer.setLocalStateField('viewport', { kind: 'sheet', x: 0, y: 1, cell: 'C19' });
      transmit(local, peer);
    });
    expect(screen.getByRole('button', { name: 'Ada · Here · C19' })).toBeInTheDocument();
    act(() => {
      peer.setLocalStateField('viewport', { kind: 'sheet', x: 0, y: 1, cell: 'E5' });
      transmit(local, peer);
    });
    expect(screen.getByRole('button', { name: 'Ada · Here · E5' })).toBeInTheDocument();
    act(() => {
      peer.setLocalStateField('viewport', {
        kind: 'canvas',
        x: 1e12,
        y: 0,
        cell: 'private cell text',
      });
      transmit(local, peer);
    });
    expect(peerViewport(local, peer.clientID)).toBeNull();
    expect(screen.queryByText('private cell text')).toBeNull();
  });
  it('tracks scrolling across different viewport sizes, stops on input and sends no feedback', async () => {
    const local = makeAwareness();
    const peer = joinPeer(local, 'Sarah');
    const pane = document.createElement('div');
    Object.defineProperties(pane, {
      scrollHeight: { value: 950 },
      clientHeight: { value: 150 },
      scrollWidth: { value: 350 },
      clientWidth: { value: 150 },
    });
    const select = vi.fn();
    const stop = shareScroller(local, { peer: peer.clientID, select }, pane);
    try {
      for (let i = 0; i < 100; i++) {
        peer.setLocalStateField('viewport', { kind: 'sheet', x: i / 198, y: i / 132, cell: 'C19' });
        transmit(local, peer);
      }
      await waitFor(() => {
        expect(pane.scrollTop).toBe(600);
      });
      expect(pane.scrollLeft).toBe(100);
      pane.dispatchEvent(new Event('wheel'));
      expect(select).toHaveBeenCalledWith(null);
      expect(local.getLocalState()?.viewport).toBeUndefined();
    } finally {
      stop();
    }
    pane.dispatchEvent(new Event('wheel'));
    expect(select).toHaveBeenCalledTimes(1);
  });
  it('releases the view on Escape or disconnect', () => {
    const local = makeAwareness();
    const peer = joinPeer(local, 'James');
    const { result, unmount } = renderHook(() => useFollow(local));
    act(() => {
      result.current.select(peer.clientID);
    });
    expect(result.current.peer).toBe(peer.clientID);
    act(() => {
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
    });
    expect(result.current.peer).toBeNull();
    act(() => {
      result.current.select(peer.clientID);
    });
    act(() => {
      awarenessProtocol.removeAwarenessStates(local, [peer.clientID], 'test');
    });
    expect(result.current.peer).toBeNull();
    unmount();
  });
});
