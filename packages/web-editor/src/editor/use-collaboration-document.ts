import { useEffect, useRef, useState } from 'react';
import { Awareness } from 'y-protocols/awareness';
import { Doc } from 'yjs';

interface CollaborationDocument {
  doc: Doc;
  awareness: Awareness;
}

/** Each editor is keyed by item. Its document and presence survive socket reconnects
 * and effect replays. The cursor plugins need both objects on the first render. */
export function useCollaborationDocument(): CollaborationDocument {
  const [current] = useState<CollaborationDocument>(() => {
    const doc = new Doc();
    // Strict Mode may discard a state initializer. Start the presence timer only
    // when the editor actually consumes the retained session.
    let presence: Awareness | undefined;
    return {
      doc,
      get awareness() {
        return (presence ??= new Awareness(doc));
      },
    };
  });
  const mounted = useRef(false);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      // React can immediately reattach the same editor. The transport detaches
      // synchronously. Destroying the document also disposes its awareness timer.
      queueMicrotask(() => {
        if (!mounted.current) current.doc.destroy();
      });
    };
  }, [current]);
  return current;
}
