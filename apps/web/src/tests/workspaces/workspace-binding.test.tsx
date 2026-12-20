import { render, waitFor } from '@testing-library/react';
import { StrictMode, useEffect, type ReactNode } from 'react';
import { MemoryRouter, useNavigate, type NavigateFunction } from 'react-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { App } from '../../app';
import {
  STUB_WORKSPACE,
  stubCoreApi,
  type StubWorkspace,
} from '@nix/web-foundation/testing/api-stub';
import { signedIn } from '@nix/web-foundation/testing/render-with-router';
import { requestUrl } from '@nix/web-foundation/testing/request-url';

const SHARED: StubWorkspace = {
  ...STUB_WORKSPACE,
  id: '00000000-0000-4000-8000-000000000002',
  name: 'Shared research',
  kind: 'shared',
  canLeave: true,
  canUseDailyNotes: false,
};

beforeEach(() => {
  signedIn();
});

describe('workspace binding under StrictMode', () => {
  it.each([
    ['workspace opening', '', (path: string) => path.endsWith('/open'), true],
    ['calendar', '/calendar', (path: string) => path.endsWith('/calendar'), true],
    ['graph', '/graph', (path: string) => path.endsWith('/graph'), true],
    ['Daily notes', '/daily/2026-08-30', (path: string) => path.includes('/daily-notes/'), false],
  ] as const)(
    'aborts the deferred %s request from workspace A before workspace B can answer',
    async (_label, suffix, matchesResource, requestsInSharedWorkspace) => {
      stubCoreApi({ workspaces: [STUB_WORKSPACE, SHARED] });
      const fallbackFetch = fetch;
      const aSignals: AbortSignal[] = [];
      let bRequests = 0;
      let navigate: NavigateFunction = () => Promise.resolve();
      vi.stubGlobal(
        'fetch',
        vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
          const request = input instanceof Request ? input : null;
          const url = requestUrl(input);
          const path = new URL(url, location.origin).pathname;
          const signal = init?.signal ?? request?.signal;
          // A bootstrap may supply the list without the selected workspace snapshot.
          if (path === '/api/v1/me/bootstrap') return fallbackFetch(path, init);
          if (path.includes(`/workspaces/${STUB_WORKSPACE.id}/`) && matchesResource(path)) {
            if (signal === undefined) {
              throw new Error('A workspace resource request must be cancellable.');
            }
            aSignals.push(signal);
            if (signal.aborted) {
              return Promise.reject(new DOMException('The request was aborted.', 'AbortError'));
            }
            return new Promise<Response>((_resolve, reject) => {
              signal.addEventListener(
                'abort',
                () => {
                  reject(new DOMException('The request was aborted.', 'AbortError'));
                },
                { once: true },
              );
            });
          }
          if (path.includes(`/workspaces/${SHARED.id}/`) && matchesResource(path)) bRequests += 1;
          return fallbackFetch(input, init);
        }),
      );

      render(
        <StrictMode>
          <MemoryRouter initialEntries={[`/w/${STUB_WORKSPACE.id}${suffix}`]}>
            <NavigationDriver
              ready={(value) => {
                navigate = value;
              }}
            />
            <App />
          </MemoryRouter>
        </StrictMode>,
      );

      await waitFor(() => {
        expect(aSignals.some((signal) => !signal.aborted)).toBe(true);
      });
      const activeA = aSignals.findLast((signal) => !signal.aborted);
      expect(activeA).toBeDefined();

      void navigate(`/w/${SHARED.id}${suffix}`);

      await waitFor(() => {
        expect(activeA?.aborted).toBe(true);
      });
      if (requestsInSharedWorkspace) {
        expect(bRequests).toBeGreaterThan(0);
      } else {
        expect(bRequests).toBe(0);
      }
    },
  );
});

function NavigationDriver({
  ready,
}: {
  readonly ready: (navigate: NavigateFunction) => void;
}): ReactNode {
  const navigate = useNavigate();
  useEffect(() => {
    ready(navigate);
  }, [navigate, ready]);
  return null;
}
