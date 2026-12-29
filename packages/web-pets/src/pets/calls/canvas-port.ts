import type { CompanionCanvas } from '@nix/companion';
import { readPetCanvas, readQuery } from '@nix/companion/canvas-reader';
import { WorkspaceToolRefusal } from '@nix/companion/tool-args';
import { bodyCacheAccountEpoch } from '@nix/web-foundation/lib/body-cache';
import { useSessionStore } from '@nix/web-foundation/lib/session-store';

export function createCallCanvas(getAccessToken: () => Promise<string | null>): CompanionCanvas {
  const subject = useSessionStore.getState().profile?.subject;
  const epoch = subject === undefined ? null : bodyCacheAccountEpoch(subject);
  const unavailable = () =>
    new WorkspaceToolRefusal('The browser session changed. Open a new call to read the canvas.');

  function checkSession() {
    const current = useSessionStore.getState();
    if (
      subject === undefined ||
      epoch === null ||
      current.status !== 'authenticated' ||
      current.profile?.subject !== subject ||
      bodyCacheAccountEpoch(subject) !== epoch
    )
      throw unavailable();
  }

  return {
    async read(itemId, query, signal) {
      const page = readQuery.parse(query);
      signal.throwIfAborted();
      checkSession();
      const token = await getAccessToken();
      signal.throwIfAborted();
      checkSession();
      if (!token) throw unavailable();
      const collabUrl = new URL('/collab/', globalThis.location.origin).href;
      const canvas = await readPetCanvas(
        {
          collabUrl,
          itemId,
          token,
          fetchImpl(input, init) {
            checkSession();
            return fetch(input, init);
          },
        },
        page,
        signal,
      );
      signal.throwIfAborted();
      checkSession();
      return canvas;
    },
    edit() {
      return Promise.reject(
        new WorkspaceToolRefusal('To change this canvas, open a plan in Nix and review the edit.'),
      );
    },
  };
}
