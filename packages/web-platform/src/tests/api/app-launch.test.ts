import { createNixClient, navigation, pets, uiSettings } from '@nix/api-client';
import { STUB_WORKSPACE, item } from '@nix/web-foundation/testing/api-stub';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createLaunch } from '../../api/app-launch';
import { beginWorkspaceSelection, createWorkspaceOpening } from '../../api/workspace-opening';

const id = STUB_WORKSPACE.id;
const other = '33333333-3333-4333-8333-333333333333';
const initialWorkspace = {
  workspace: STUB_WORKSPACE,
  roots: { items: [item({ id: other, title: 'First' })], nextCursor: 'page-2' },
  petRunsDisabled: true,
};
const response = {
  principal: {
    id: other,
    tenantId: id,
    displayName: 'Tester',
    email: null,
    isTenantAdministrator: false,
  },
  workspaces: { items: [STUB_WORKSPACE], nextCursor: null },
  uiSettings: { settings: {}, revision: 7 },
  petSettings: { settings: { enabled: false, activePetId: null, profiles: [] }, revision: 5 },
  arrangement: { groups: [], pinnedWorkspaceIds: [id], revision: 1 },
  bookmarks: { items: [], hidden: 0 },
  inbox: { items: [], unread: 0, revision: 9, nextCursor: null },
  initialWorkspace,
};

function setup() {
  const fetch = vi
    .fn()
    .mockResolvedValueOnce(Response.json(response))
    .mockImplementation(() => Promise.resolve(Response.json(initialWorkspace)));
  vi.stubGlobal('fetch', fetch);
  const client = createNixClient({
    baseUrl: 'https://nix.test',
    tokens: {
      getAccessToken: () => Promise.resolve('test'),
      refreshAccessToken: () => Promise.resolve('test'),
    },
  });
  const launch = createLaunch(client, id);
  return { fetch, client, launch, signal: new AbortController().signal };
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe('workspace launch', () => {
  it('hydrates the existing account keys, hands the page once to pending readers and refreshes on re-entry', async () => {
    const { fetch, client, launch, signal } = setup();
    expect((await launch.load(signal)).items[0]?.id).toBe(id);
    expect((await client.query(pets.settings())).revision).toBe(5);
    expect((await client.query(uiSettings.settings())).revision).toBe(7);
    expect(launch.takeInbox()?.revision).toBe(9);
    expect(launch.takeInbox()).toBeNull();
    const opening = createWorkspaceOpening(client, id, launch);
    const [a, b] = await Promise.all([opening.read(signal), opening.read(signal)]);
    expect(a.roots.nextCursor).toBe('page-2');
    expect(b).toEqual(a);
    expect(b).not.toHaveProperty('templates');
    expect(b).not.toHaveProperty('templatesDeferred');
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(client.cache.peek(['me', 'bootstrap', id])).toBeUndefined();
    expect(client.cache.peek(['workspaces', id, 'launch'])).toBeUndefined();
    await createWorkspaceOpening(client, id, launch).read(signal);
    expect(fetch).toHaveBeenCalledTimes(2);
    launch.clear();
  });
  it('lets the deferred tree loader join the same mount as the run reader', async () => {
    const { launch, client, signal, fetch } = setup();
    await launch.load(signal);
    const opening = createWorkspaceOpening(client, id, launch);
    const immediate = opening.read(signal);
    const tree = Promise.resolve().then(() => opening.read(signal));
    const [fromShell, fromTree] = await Promise.all([immediate, tree]);
    expect(fromTree).toBe(fromShell);
    expect(fetch).toHaveBeenCalledTimes(1);
    await opening.read(signal);
    expect(fetch).toHaveBeenCalledTimes(2);
    launch.clear();
  });
  it('hands a finished workspace selection to the destination once and only once', async () => {
    const { client, signal, fetch } = setup();
    fetch.mockReset().mockImplementation(() => Promise.resolve(Response.json(initialWorkspace)));
    beginWorkspaceSelection(client, STUB_WORKSPACE);
    await vi.waitFor(() => {
      expect(fetch).toHaveBeenCalledOnce();
    });
    const reading = createWorkspaceOpening(client, id, null);
    await Promise.all([reading.read(signal), Promise.resolve().then(() => reading.read(signal))]);
    expect(fetch).toHaveBeenCalledOnce();
    await reading.read(signal);
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it('never starts a protected, archived or invitation-only page and cancels on invalidation', async () => {
    const { client, signal, fetch } = setup();
    beginWorkspaceSelection(client, { ...STUB_WORKSPACE, passwordProtected: true });
    beginWorkspaceSelection(client, { ...STUB_WORKSPACE, pendingInvitationId: other });
    beginWorkspaceSelection(client, { ...STUB_WORKSPACE, lifecycleState: 'archived' });
    await Promise.resolve();
    expect(fetch).not.toHaveBeenCalled();
    fetch.mockReset().mockImplementation(() => Promise.resolve(Response.json(initialWorkspace)));
    beginWorkspaceSelection(client, STUB_WORKSPACE);
    await vi.waitFor(() => {
      expect(fetch).toHaveBeenCalledOnce();
    });
    client.cache.invalidatePrefix(['workspaces', id]);
    await createWorkspaceOpening(client, id, null).read(signal);
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it('drops the first page after invalidation, expiry or a redirected workspace', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    for (const event of ['invalidation', 'expired', 'redirect']) {
      const { client, launch, signal } = setup();
      await launch.load(signal);
      if (event === 'invalidation') client.cache.invalidatePrefix(['workspaces', id]);
      if (event === 'expired') vi.advanceTimersByTime(5001);
      if (event === 'redirect') expect(launch.takeWorkspace(other)).toBeNull();
      expect(launch.takeWorkspace(id)).toBeNull();
      if (event !== 'redirect') expect(launch.takeInbox()).toBeNull();
      launch.clear();
    }
  });
  it('rejects a closed or wrong workspace, a child in the root page, and an unsolicited launch target', () => {
    const schema = navigation.bootstrap(id).schema;
    expect(schema.safeParse({ ...response, initialWorkspace: null }).success).toBe(true);
    expect(navigation.bootstrap().schema.safeParse(response).success).toBe(false);
    expect(navigation.bootstrap(other).schema.safeParse(response).success).toBe(false);
    expect(
      schema.safeParse({
        ...response,
        workspaces: { items: [{ ...STUB_WORKSPACE, passwordProtected: true }], nextCursor: null },
      }).success,
    ).toBe(false);
    const roots = {
      ...initialWorkspace.roots,
      items: [{ ...initialWorkspace.roots.items[0], parentId: id }],
    };
    expect(
      navigation.openWorkspace(id).schema.safeParse({ ...initialWorkspace, roots }).success,
    ).toBe(false);
  });
  it('never uses a canceled launch for a later identity', async () => {
    const { client, launch } = setup();
    const controller = new AbortController();
    const pending = launch.load(controller.signal);
    controller.abort();
    await expect(pending).rejects.toBeDefined();
    expect(launch.takeWorkspace(id)).toBeNull();
    expect(launch.takeInbox()).toBeNull();
    const key = pets.settings().cacheKey;
    if (!key) throw new Error('Missing companion settings cache key.');
    expect(client.cache.peek(key)).toBeUndefined();
  });
});
