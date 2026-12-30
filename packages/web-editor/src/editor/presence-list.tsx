import { useChatActions } from '@nix/web-foundation/layout/chat-actions';
import { Eye, MessageCircle, MoreHorizontal, X } from 'lucide-react';
import { Button, Icon, Menu, Text, focusRing } from '@nix/ui';
import { useSyncExternalStore, type ReactNode } from 'react';
import { peerViewport, type Follow } from './follow-viewport';
import type { Awareness } from 'y-protocols/awareness';

/**
 * Who else is in this document right now.
 *
 * Read from awareness and never from anywhere else: presence is a fact about now, the
 * server broadcasts it and forgets it, and the moment a connection drops the roster
 * shrinks - showing a colleague who already left would be the dishonest version of this
 * component.
 */

export interface PresenceListProps {
  readonly awareness: Awareness;
  readonly follow?: Follow;
}

interface Peer {
  readonly clientId: number;
  readonly name: string;
  readonly color: string;
  readonly status: string;
  readonly cell: string | undefined;
}

/** How many peers are shown before the rest collapse into a count. */
const SHOWN = 4;

function readPeers(awareness: Awareness): Peer[] {
  const peers: Peer[] = [];
  for (const [clientId, state] of awareness.getStates()) {
    if (clientId === awareness.clientID) {
      continue;
    }
    const user = (state as { user?: { name?: unknown; color?: unknown } }).user;
    if (!user || typeof user.name !== 'string') {
      continue;
    }
    peers.push({
      clientId,
      name: user.name.slice(0, 80),
      cell: peerViewport(awareness, clientId)?.cell,
      status:
        ['Available', 'Busy', 'Away', 'Focusing'].find((value) => value === state.availability) ??
        (state.readOnly === true ? 'Viewing' : 'Here'),
      color: typeof user.color === 'string' ? user.color : 'var(--color-accent)',
    });
  }
  return peers.sort((a, b) => a.clientId - b.clientId);
}

export function PresenceList({ awareness, follow }: PresenceListProps): ReactNode {
  const chats = useChatActions();
  const peers = useSyncExternalStore(
    (onChange) => {
      awareness.on('change', onChange);
      return () => {
        awareness.off('change', onChange);
      };
    },
    // Serialised so the store only re-renders when the roster actually changed, not on
    // every cursor twitch - awareness fires for selections too, and a presence list that
    // re-rendered per keystroke of every colleague would be paying for data it ignores.
    () => JSON.stringify(readPeers(awareness)),
  );

  const roster = JSON.parse(peers) as Peer[];
  if (roster.length === 0) {
    return null;
  }

  const leader = roster.find((person) => person.clientId === follow?.peer);
  // While following, replace the faces with the current name. Keep everyone
  // else available in the menu, even when the leader was in the overflow.
  const shown = leader ? [] : roster.slice(0, SHOWN);
  const others = leader ? roster.filter((peer) => peer !== leader) : roster.slice(SHOWN);
  const overflow = others.length;

  return (
    <div
      role="group"
      aria-live="polite"
      aria-label={`${String(roster.length)} ${roster.length === 1 ? 'person' : 'people'} here`}
      className="flex min-w-0 items-center"
    >
      {leader && follow ? (
        <Button
          variant="ghost"
          className="max-w-52 shrink"
          aria-label={`Stop following ${leader.name}`}
          title={`Stop following ${leader.name}`}
          onClick={() => {
            follow.select(null);
          }}
        >
          <Icon icon={Eye} size="sm" className="shrink-0" />
          <Text as="span" variant="bodySmall" className="min-w-0 font-semibold" truncate>
            Following {leader.name}
          </Text>
          <Icon icon={X} size="sm" className="shrink-0" />
        </Button>
      ) : null}
      {shown.map((peer) => {
        const avatar = (
          <span
            key={peer.clientId}
            role="img"
            title={peer.name}
            aria-label={peer.name}
            style={
              {
                borderColor: peer.color,
              } /* design-token-exempt: the color is this peer's cursor identity, resolved from the accent ramp tokens at runtime; a class cannot vary per collaborator. */
            }
            // A quiet profile: initials on the surface, the cursor colour only as a thin outline.
            className="flex size-8 shrink-0 items-center justify-center rounded-full border bg-surface any-pointer-coarse:size-9"
          >
            <Text as="span" variant="note" className="font-semibold" aria-hidden="true">
              {initialsOf(peer.name)}
            </Text>
          </span>
        );
        // Awareness is an untrusted display name. Always ask the sender to choose a real directory entry.
        if (follow) {
          const label = [peer.name, peer.status, peer.cell].filter(Boolean).join(' · ');
          return (
            <Menu
              key={peer.clientId}
              label={label}
              items={[
                {
                  label: `Follow ${peer.name}`,
                  icon: Eye,
                  onSelect: () => {
                    follow.select(peer.clientId);
                  },
                },
                ...(chats
                  ? [
                      {
                        label: `Find ${peer.name} in Chats`,
                        icon: MessageCircle,
                        onSelect: () => {
                          chats.findPerson(peer.name);
                        },
                      },
                    ]
                  : []),
              ]}
            >
              {(trigger) => (
                <Button
                  {...trigger}
                  title={label}
                  aria-label={label}
                  variant="subtle"
                  className="w-(--control-md) shrink-0"
                >
                  {avatar}
                </Button>
              )}
            </Menu>
          );
        }
        return chats ? (
          <button
            type="button"
            key={peer.clientId}
            aria-label={`Find ${peer.name} in Chats`}
            title={`Find ${peer.name} in Chats`}
            className={`grid size-(--control-md) shrink-0 place-items-center rounded-full hover:bg-accent/15 any-pointer-coarse:size-(--control-lg) ${focusRing}`}
            onClick={() => {
              chats.findPerson(peer.name);
            }}
          >
            {avatar}
          </button>
        ) : (
          avatar
        );
      })}
      {follow ? (
        <Menu
          label="Presence options"
          items={[
            ...(leader && chats
              ? [
                  {
                    key: 'leader-chat',
                    label: `Find ${leader.name} in Chats`,
                    icon: MessageCircle,
                    onSelect: () => {
                      chats.findPerson(leader.name);
                    },
                  },
                ]
              : []),
            ...others.map((peer) => ({
              key: String(peer.clientId),
              icon: Eye,
              label: `Follow ${peer.name}`,
              onSelect: () => {
                follow.select(peer.clientId);
              },
            })),
            ...['Available', 'Busy', 'Away', 'Focusing'].map((value) => ({
              label: `Set status to ${value}`,
              onSelect: () => {
                awareness.setLocalStateField('availability', value);
              },
            })),
          ]}
        >
          {(trigger) => (
            <Button
              {...trigger}
              variant="subtle"
              className="min-w-(--control-md) shrink-0"
              aria-label="Presence options"
              title="Presence options"
            >
              {overflow > 0 ? `+${String(overflow)}` : <Icon icon={MoreHorizontal} size="sm" />}
            </Button>
          )}
        </Menu>
      ) : null}
      {!follow && overflow > 0 ? (
        <Text variant="caption" as="span" tone="muted">
          +{overflow}
        </Text>
      ) : null}
    </div>
  );
}

export function initialsOf(name: string): string {
  const words = name.trim().split(/\s+/);
  const first = words[0]?.charAt(0) ?? '';
  const last = words.length > 1 ? (words[words.length - 1]?.charAt(0) ?? '') : '';
  return `${first}${last}`.toUpperCase() || '?';
}
