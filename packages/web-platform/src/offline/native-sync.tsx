import { createNixClient, files, isNixApiError, principal, workspaces } from '@nix/api-client';
import type { SqliteMirrorStore } from '@nix/sync-sqlite';
import { createFetchMirrorApi, MirrorUnreachableError } from '@nix/sync-core/fetch-api';
import { useSessionStore } from '@nix/web-foundation/lib/session-store';
import {
  injectBodyCache,
  injectPendingBodySink,
  indexedBodyCache,
} from '@nix/web-foundation/lib/body-cache';
import { useEffect, type ReactNode } from 'react';

import { useApiClient } from '../api/api-client-provider';
import { useAuth } from '../auth/auth-provider';
import {
  acknowledgeMirroredDrafts,
  restoreUnqueuedDrafts,
  createMirrorBodyCache,
  createMirrorPendingSink,
} from './mirror-body-cache';
import { REMEMBERED, rememberKey } from './mirror-fetch';
import { getNativeMirror, type NativeMirror } from './native-mirror';
import {
  getOfflineState,
  setOfflineState,
  subscribeOfflineState,
  useOfflineState,
} from './offline-state';
import { getShellFetch } from './shell-fetch';
import { createSyncScheduler, describeSyncProblem, runFullSync, type SyncReport } from './sync';

/**
 * Keeps the iOS shell's offline copy current. Renders nothing, and does nothing at all outside the
 * shell. Mounted under the API client, so every call here goes through the same session.
 */

/** Dispatched on window by the native shell when the system grants it background time. */
export const BACKGROUND_SYNC_EVENT = 'nix:background-sync';

/** The small boot reads (preferences, settings) are kept by the shell's fetch as they pass by. */
async function warmRemembered(getToken: () => Promise<string | null>): Promise<void> {
  const shellFetch = getShellFetch();
  const token = await getToken();
  if (shellFetch === undefined || token === null) return;
  await Promise.all(
    [...REMEMBERED].map((path) =>
      shellFetch(path, {
        headers: { authorization: `Bearer ${token}` },
        credentials: 'omit',
      }).catch(() => undefined),
    ),
  );
}

/**
 * Shows what the sync could not do, with a notification when it starts failing (iOS shows it only
 * while the app is off screen), and clears it once a pass does everything. A pass that got no
 * answer from the network says nothing either way.
 */
function reportSyncProblem(mirror: NativeMirror, report: SyncReport, draftsReady: boolean): void {
  if (report.unreachable || !navigator.onLine) return;
  const problem =
    [describeSyncProblem(report), draftsReady ? null : 'Some saved note edits could not be queued.']
      .filter(Boolean)
      .join(' ') || null;
  const before = getOfflineState().syncProblem;
  setOfflineState({ syncProblem: problem });
  if (problem !== null && before === null)
    void mirror.notify({ title: 'Nix could not sync', body: `${problem} Open Nix to try again.` });
}

export function NativeSync(): ReactNode {
  const mirror = getNativeMirror();
  const client = useApiClient();
  const { getAccessToken, handleSessionRefusal } = useAuth();
  const profile = useSessionStore((state) => state.profile);
  const status = useSessionStore((state) => state.status);
  const { bootOffline } = useOfflineState();

  useEffect(() => {
    if (mirror === null || status !== 'authenticated' || profile === null) return;
    const controller = new AbortController();
    const { signal } = controller;
    const stopped = (): boolean => signal.aborted;
    let ready: SqliteMirrorStore | null = null;
    const origin = globalThis.location.origin;
    const tokenForPass = async (forceRefresh = false): Promise<string> => {
      const token = await getAccessToken(forceRefresh);
      if (
        stopped() ||
        token === null ||
        useSessionStore.getState().profile?.subject !== profile.subject
      )
        throw new MirrorUnreachableError();
      return token;
    };
    // UI reads fall back to the mirror. Only live Core responses can establish whose copy
    // to open, which workspaces to retain, or which file bytes to download into it.
    const core = createNixClient({
      baseUrl: origin,
      tokens: { getAccessToken: tokenForPass, refreshAccessToken: () => tokenForPass(true) },
      telemetry: {
        onRequestError: ({ status, code }) => {
          if (!stopped() && (status === 401 || code === 'auth.principal_inactive'))
            handleSessionRefusal(profile.subject, code === 'auth.principal_inactive');
        },
      },
    });

    const openCopy = async (): Promise<SqliteMirrorStore | null> => {
      let store = mirror.current();
      if (!bootOffline) {
        const me = await core.query(principal.currentPrincipal(), { forceRefresh: true, signal });
        // The session may have ended while that was in flight: a late answer must not reopen a
        // copy that was just locked or wiped.
        if (stopped() || useSessionStore.getState().profile?.subject !== profile.subject)
          return null;
        store = await mirror.open({ tenantId: me.tenantId, principalId: me.id });
        if (stopped()) return null;
        await mirror.saveSession({
          profile: { subject: profile.subject, name: profile.name, email: profile.email },
        });
        await store.setSetting(rememberKey('/api/v1/me'), JSON.stringify(me));
        // iOS asks once, here at sign-in, so a later failure can be said while the app is closed.
        void mirror.notify();
      }
      if (store === null || stopped()) return null;
      const body = createMirrorBodyCache(
        () => mirror.current(),
        indexedBodyCache,
        () => useSessionStore.getState().profile?.subject,
      );
      injectBodyCache(body);
      injectPendingBodySink(
        createMirrorPendingSink(
          () => mirror.current(),
          () => useSessionStore.getState().profile?.subject,
        ),
      );

      return store;
    };

    const api = createFetchMirrorApi({
      coreUrl: origin,
      collabUrl: `${origin}/collab`,
      getToken: tokenForPass,
      // AuthProvider closes expired sessions and preserves their unsent work. A late pass
      // must not turn the same refusal into a second account-wide wipe.
      fetch: (input, init) => fetch(input, { ...init, signal }),
    });
    const ownerId = crypto.randomUUID();
    const scheduler = createSyncScheduler(async () => {
      if (stopped()) return false;
      try {
        ready ??= await openCopy();
      } catch (error) {
        if (!stopped()) {
          console.error('Offline copy could not be opened', error);
          setOfflineState({
            syncProblem: 'The offline copy could not be opened, so Nix will not work offline.',
          });
        }
        return false;
      }
      if (ready === null || stopped() || bootOffline || !navigator.onLine) return false;
      const store = ready;
      await mirror.keepAwake(true);
      try {
        const draftsReady = await restoreUnqueuedDrafts(store, profile.subject, signal).catch(
          () => false,
        );
        if (stopped()) return false;
        const outcome = await runFullSync({
          mirror,
          store,
          api,
          ownerId,
          signal,
          listWorkspaces: async () => {
            const all = [];
            for await (const workspace of core.paginate(workspaces.listWorkspaces(), { signal }))
              all.push(workspace);
            return all;
          },
          loadDailySettings: (id) =>
            core.query(workspaces.dailyNoteSettings(id), { forceRefresh: true, signal }),
          // Queued changes were replayed: item ids and lists the screens hold may have changed.
          onReplayed: () => {
            client.invalidate(['items']);
            client.invalidate(['workspaces']);
          },
          capability: (itemId, versionId) =>
            core.query(files.downloadFile(itemId, versionId), { forceRefresh: true, signal }),
        });
        if (stopped() || outcome === 'revoked') return false;
        // Drafts the pass has confirmed no longer need replaying when their note is reopened.
        await acknowledgeMirroredDrafts(store, profile.subject).catch(() => undefined);
        if (stopped()) return false;
        const finishedAt = Date.now();
        setOfflineState({
          lastSyncedAt: finishedAt,
          ...(outcome.complete &&
            draftsReady && {
              lastCompleteSyncAt: finishedAt,
              onlineOnlyFiles: outcome.onlineOnlyFiles,
            }),
        });
        reportSyncProblem(mirror, outcome, draftsReady);
        await warmRemembered(() => getAccessToken());
        return outcome.more;
      } catch (error) {
        // The scheduler drops errors, so a pass that failed whole (the workspace list, the store)
        // is said here. No answer from the network says nothing about the sync itself.
        if (
          stopped() ||
          error instanceof MirrorUnreachableError ||
          (isNixApiError(error) && (error.kind === 'network' || error.kind === 'timeout')) ||
          getOfflineState().networkDown
        )
          return false;
        // The shell rolled back a pass iOS suspended: run it again, there is nothing to report.
        if (error instanceof Error && error.message.includes('Transaction is not open'))
          return true;
        console.error('Sync failed', error);
        setOfflineState({ syncProblem: 'Nix could not sync. It will try again.' });
        return false;
      } finally {
        await mirror.keepAwake(false);
      }
    });
    const stopScheduler = scheduler.start();
    // Writes queued while the connection was flaky go out as soon as a request gets through.
    let wasDown = getOfflineState().networkDown;
    let resyncAt = getOfflineState().resyncRequestedAt;
    const unsubscribe = subscribeOfflineState(() => {
      const { networkDown: down, resyncRequestedAt } = getOfflineState();
      // A pass already running may be past the workspace this is about: one more follows it.
      if ((wasDown && !down) || resyncRequestedAt !== resyncAt) void scheduler.trigger(true);
      wasDown = down;
      resyncAt = resyncRequestedAt;
    });
    // The shell was woken in the background by the system (iOS background refresh): one pass.
    const background = (): void => {
      void scheduler.trigger(true);
    };
    window.addEventListener(BACKGROUND_SYNC_EVENT, background);
    return () => {
      controller.abort();
      window.removeEventListener(BACKGROUND_SYNC_EVENT, background);
      unsubscribe();
      stopScheduler();
      injectBodyCache(undefined);
      injectPendingBodySink(undefined);
    };
  }, [bootOffline, client, getAccessToken, handleSessionRefusal, mirror, profile, status]);

  return null;
}
