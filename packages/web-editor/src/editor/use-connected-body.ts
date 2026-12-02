import { useReducer } from 'react';
import { useOfflineState } from '@nix/web-platform/offline/offline-state';
import type { SyncState } from './collab-sync';

interface BodyState {
  connection: SyncState;
  copy: 'missing' | 'cached' | 'current';
}

function reduceBody(state: BodyState, event: SyncState | 'local-copy' | 'initial-sync'): BodyState {
  if (event === 'local-copy')
    return state.copy === 'missing' ? { ...state, copy: 'cached' } : state;
  if (event === 'initial-sync')
    return state.copy === 'current' ? state : { ...state, copy: 'current' };
  // A reconnect must receive the document again before writing into it.
  const copy =
    state.copy === 'current' && event !== 'live' && event !== 'readonly' ? 'cached' : state.copy;
  return state.connection === event && state.copy === copy ? state : { connection: event, copy };
}

interface ConnectedBody {
  report: (event: SyncState | 'local-copy' | 'initial-sync') => void;
  syncState: SyncState;
  showBody: boolean;
  readOnly: boolean;
  notice: string | null;
}

/** Canvas and sheet bodies can cache a confirmed copy, but have no durable offline draft journal. */
export function useConnectedBody(noun: 'canvas' | 'sheet'): ConnectedBody {
  const [state, report] = useReducer(reduceBody, { connection: 'connecting', copy: 'missing' });
  const { networkDown, bootOffline } = useOfflineState();
  const disconnected =
    bootOffline || networkDown || state.connection === 'offline' || state.connection === 'pending';
  const hasCopy = state.copy !== 'missing';
  const notice = disconnected ? `Reconnect to ${hasCopy ? 'edit' : 'open'} this ${noun}.` : null;
  return {
    report,
    syncState: state.connection,
    showBody: hasCopy || (!disconnected && state.connection !== 'degraded'),
    readOnly: disconnected || state.connection !== 'live' || state.copy !== 'current',
    notice,
  };
}
