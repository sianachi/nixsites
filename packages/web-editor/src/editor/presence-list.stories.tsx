import { useEffect, type ReactNode } from 'react';
import {
  Awareness,
  applyAwarenessUpdate,
  encodeAwarenessUpdate,
  removeAwarenessStates,
} from 'y-protocols/awareness';
import { Doc } from 'yjs';
import { useCollaborationDocument } from './use-collaboration-document';
import { PresenceList } from './presence-list';
import { useFollow } from './follow-viewport';

export default { title: 'Nix/Collaboration/Presence' };

function Room({ names }: { names: readonly string[] }): ReactNode {
  const { awareness } = useCollaborationDocument();
  const follow = useFollow(awareness);
  useEffect(() => {
    const members = names.map((name) => {
      const peer = new Awareness(new Doc());
      peer.setLocalStateField('user', { name, color: 'var(--color-accent)' });
      applyAwarenessUpdate(awareness, encodeAwarenessUpdate(peer, [peer.clientID]), 'fixture');
      return peer;
    });
    return () => {
      removeAwarenessStates(
        awareness,
        members.map((peer) => peer.clientID),
        'fixture',
      );
      for (const peer of members) peer.doc.destroy();
    };
  }, [awareness, names]);
  return <PresenceList awareness={awareness} follow={follow} />;
}
export const ThreePeople = {
  render: (): ReactNode => <Room names={['Maya Chen', 'Leo Park', 'Nora Ellis']} />,
};
export const BusyRoom = {
  render: (): ReactNode => (
    <Room
      names={['Amara Hall', 'Ada Okafor', 'Maya Chen', 'Leo Park', 'Nora Ellis', 'Sam Ortiz']}
    />
  ),
};
