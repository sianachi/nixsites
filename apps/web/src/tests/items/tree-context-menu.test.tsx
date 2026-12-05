import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes } from 'react-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { StatusLine, UndoProvider } from '@nix/ui';
import { ApiClientProvider } from '@nix/web-platform/api/api-client-provider';
import { AuthProvider } from '@nix/web-platform/auth/auth-provider';
import { useSessionStore } from '@nix/web-foundation/lib/session-store';
import { browserStorage } from '@nix/web-foundation/lib/browser-storage';
import { itemLandmarksKey } from '@nix/web-foundation/lib/item-landmarks';
import { WorkspaceSidebar } from '../../items/workspace-sidebar';
import { MobileWorkspaceBrowser } from '../../items/mobile-workspace-browser';
import type { TreeItem, WorkspaceTree } from '@nix/web-collections/items/use-workspace-tree';
import {
  CapabilitiesProvider,
  NO_CAPABILITIES,
} from '@nix/web-platform/session/capabilities-context';
import { WorkspaceProvider } from '@nix/web-workspaces/workspaces/workspace-context';
import { STUB_WORKSPACE } from '@nix/web-foundation/testing/api-stub';
import { memoryStorage } from '@nix/web-foundation/testing/memory-storage';
import { signedIn } from '@nix/web-foundation/testing/render-with-router';

/**
 * The sidebar row's secondary-click menu: the row's existing actions, where a desktop user looks
 * for them first, instead of the browser's Back / Reload / Inspect menu.
 */

const ROOT_A: TreeItem = {
  id: 'aaaaaaaa-1111-4111-8111-aaaaaaaaaaaa',
  title: 'First',
  type: 'note',
  parentId: null,
  hasChildren: false,
  seq: 1000,
  lifecycleState: 'active',
};

const ROOT_B: TreeItem = {
  ...ROOT_A,
  id: 'bbbbbbbb-1111-4111-8111-bbbbbbbbbbbb',
  title: 'Second',
  seq: 2000,
};
const ROOT_C: TreeItem = {
  ...ROOT_A,
  id: 'cccccccc-1111-4111-8111-cccccccccccc',
  title: 'Third',
  seq: 3000,
};

function treeOf(
  move: WorkspaceTree['move'],
  items: readonly TreeItem[] = [ROOT_A, ROOT_B, ROOT_C],
  expanded: ReadonlySet<string> = new Set(),
): WorkspaceTree {
  return {
    status: 'ready',
    error: null,
    items,
    isCreating: false,
    find: (id: string) => items.find((item) => item.id === id) ?? null,
    childrenOf: (parentId: string | null) => items.filter((item) => item.parentId === parentId),
    breadcrumbs: () => [],
    isExpanded: (itemId: string) => expanded.has(itemId),
    isLoadingChildren: () => false,
    isLocked: () => false,
    toggle: () => Promise.resolve(),
    reveal: () => Promise.resolve(),
    create: () => Promise.resolve(null),
    rename: () => Promise.resolve(),
    move,
    remove: () => Promise.resolve(),
    restore: () => Promise.resolve(),
    reload: () => Promise.resolve(),
  } as unknown as WorkspaceTree;
}

interface Callbacks {
  readonly onSelect?: (id: string) => void;
  readonly onOpenPinned?: (id: string) => void;
  readonly onOpenBeside?: (id: string) => void;
  readonly onDeleteItem?: (item: TreeItem) => void;
}

function renderSidebar(
  tree: WorkspaceTree,
  selectedId: string | null = null,
  callbacks: Callbacks = {},
  view: 'desktop' | 'mobile' = 'desktop',
  publicLinks = false,
  sites = false,
  canManage = true,
): void {
  render(
    <UndoProvider>
      <CapabilitiesProvider value={{ ...NO_CAPABILITIES, publicLinks, sites }}>
        <MemoryRouter initialEntries={[`/w/${STUB_WORKSPACE.id}`]}>
          <AuthProvider>
            <ApiClientProvider>
              <Routes>
                <Route
                  path="/w/:workspaceId"
                  element={
                    <WorkspaceProvider
                      state={{
                        status: 'ready',
                        workspaces: [{ ...STUB_WORKSPACE, canManageMembers: canManage }],
                        error: null,
                        reload: () => undefined,
                        workspaceCreated: () => undefined,
                        workspaceUpdated: () => undefined,
                        workspaceRemoved: () => undefined,
                      }}
                    >
                      {view === 'mobile' ? (
                        <MobileWorkspaceBrowser
                          tree={tree}
                          parentId={null}
                          onParent={vi.fn()}
                          onOpen={callbacks.onSelect ?? vi.fn()}
                          onClose={vi.fn()}
                        />
                      ) : (
                        <WorkspaceSidebar
                          tree={tree}
                          selectedId={selectedId}
                          onSelect={callbacks.onSelect ?? vi.fn()}
                          onOpenBeside={callbacks.onOpenBeside ?? (() => undefined)}
                          onOpenPinned={callbacks.onOpenPinned ?? (() => undefined)}
                          besideRefusal={null}
                          canOpenBeside
                          onDeleteItem={callbacks.onDeleteItem ?? vi.fn()}
                          treeRegionRef={{ current: null }}
                        />
                      )}
                    </WorkspaceProvider>
                  }
                />
              </Routes>
            </ApiClientProvider>
          </AuthProvider>
        </MemoryRouter>
      </CapabilitiesProvider>
      <StatusLine />
    </UndoProvider>,
  );
}

const CHILD: TreeItem = {
  ...ROOT_A,
  id: 'dddddddd-1111-4111-8111-dddddddddddd',
  title: 'Nested',
  parentId: ROOT_A.id,
};

function rightClick(title: string): boolean {
  return fireEvent.contextMenu(screen.getByRole('button', { name: title }), {
    clientX: 30,
    clientY: 30,
  });
}

describe('the sidebar row context menu', () => {
  it('chooses, retains, and resets a personal icon without changing the item', async () => {
    const user = userEvent.setup();
    const move = vi.fn();
    vi.stubGlobal('localStorage', memoryStorage());
    signedIn();
    renderSidebar(treeOf(move));
    rightClick('First');
    await user.click(screen.getByRole('menuitem', { name: 'Choose icon…' }));
    await user.click(screen.getByRole('button', { name: 'Notebook' }));
    await user.click(screen.getByRole('button', { name: 'Blue' }));
    await user.click(screen.getByRole('button', { name: 'Save icon' }));
    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'First' })).toHaveFocus();
    });
    const key = itemLandmarksKey(
      useSessionStore.getState().profile?.subject ?? '',
      STUB_WORKSPACE.id,
    );
    expect(JSON.parse(browserStorage()?.getItem(key) ?? '{}')).toEqual({
      [ROOT_A.id]: { icon: 'notebook', tone: 'accent' },
    });
    rightClick('First');
    await user.click(screen.getByRole('menuitem', { name: 'Choose icon…' }));
    expect(screen.getByRole('button', { name: 'Notebook' })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    expect(screen.getByRole('button', { name: 'Blue' })).toHaveAttribute('aria-pressed', 'true');
    await user.click(screen.getByRole('button', { name: 'Reset icon' }));
    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'First' })).toHaveFocus();
    });
    expect(browserStorage()?.getItem(key)).toBeNull();
    expect(move).not.toHaveBeenCalled();
  });

  it('offers Share public link on a note only when public links are on', () => {
    renderSidebar(treeOf(vi.fn()));
    rightClick('First');
    expect(screen.queryByRole('menuitem', { name: 'Share public link…' })).toBeNull();
  });

  it('leaves Share public link off a non-note even when public links are on', () => {
    const folder: TreeItem = { ...ROOT_A, type: 'folder' };
    renderSidebar(treeOf(vi.fn(), [folder]), null, {}, 'desktop', true);
    rightClick('First');
    expect(screen.queryByRole('menuitem', { name: 'Share public link…' })).toBeNull();
  });

  it('opens the share dialog from a note row when public links are on', async () => {
    const user = userEvent.setup();
    signedIn();
    renderSidebar(treeOf(vi.fn()), null, {}, 'desktop', true);
    rightClick('First');
    await user.click(screen.getByRole('menuitem', { name: 'Share public link…' }));
    expect(await screen.findByRole('dialog', { name: 'Share “First”' })).toBeInTheDocument();
  });

  it('offers Publish as a site on any row type when the server has sites and the person manages', () => {
    const folder: TreeItem = { ...ROOT_A, type: 'folder' };
    renderSidebar(treeOf(vi.fn(), [ROOT_B, folder]), null, {}, 'desktop', false, true);
    rightClick('Second');
    expect(screen.getByRole('menuitem', { name: 'Publish as a site…' })).toBeVisible();
  });

  it('leaves Publish as a site off for a non-manager and where the server has no sites', () => {
    renderSidebar(treeOf(vi.fn()), null, {}, 'desktop', false, true, false);
    rightClick('First');
    expect(screen.queryByRole('menuitem', { name: 'Publish as a site…' })).toBeNull();
  });

  it('leaves Publish as a site off where the server has no sites', () => {
    renderSidebar(treeOf(vi.fn()));
    rightClick('First');
    expect(screen.queryByRole('menuitem', { name: 'Publish as a site…' })).toBeNull();
  });

  it('replaces the browser menu with the row actions', () => {
    renderSidebar(treeOf(vi.fn()));

    expect(rightClick('Second')).toBe(false);

    const menu = screen.getByRole('menu', { name: 'Second actions' });
    expect(menu).toBeInTheDocument();
    expect(screen.getAllByRole('menuitem').map((item) => item.textContent)).toEqual([
      'Open',
      expect.stringContaining('Select'),
      'Open in a new tab',
      expect.stringContaining('Open beside'),
      expect.stringContaining('Add a note inside'),
      'Hide children in tree',
      'Bookmark',
      'Copy link',
      'Mute reminders',
      'Move to…',
      'Protect from deletion',
      'Stop new children',
      'Edit one at a time',
      'Delete',
    ]);
  });

  it('opens the same row actions from the keyboard and returns focus on Escape', async () => {
    const user = userEvent.setup();
    renderSidebar(treeOf(vi.fn()));

    const trigger = screen.getByRole('button', { name: 'Actions for First' });
    expect(fireEvent.contextMenu(trigger)).toBe(true);
    expect(screen.queryByRole('menu')).not.toBeInTheDocument();
    trigger.focus();
    await user.keyboard('{Enter}');
    expect(screen.getByRole('menu', { name: 'Actions for First' })).toBeVisible();
    expect(screen.getByRole('menuitem', { name: 'Open' })).toHaveFocus();
    await user.keyboard('{Escape}');
    expect(trigger).toHaveFocus();
  });

  it('offers open and personal hide actions on the mobile browser row', async () => {
    vi.stubGlobal('localStorage', memoryStorage());
    signedIn();
    const user = userEvent.setup();
    const onSelect = vi.fn();
    renderSidebar(treeOf(vi.fn()), null, { onSelect }, 'mobile');
    rightClick('Second');
    await user.click(screen.getByRole('menuitem', { name: 'Open' }));
    expect(onSelect).toHaveBeenCalledExactlyOnceWith(ROOT_B.id);
    rightClick('Second');
    await user.click(screen.getByRole('menuitem', { name: 'Hide for me' }));
    expect(screen.queryByRole('button', { name: 'Second' })).not.toBeInTheDocument();
  });

  it('opens, opens in a tab, and deletes the row it was opened on', async () => {
    const user = userEvent.setup();
    const onSelect = vi.fn();
    const onOpenPinned = vi.fn();
    const onDeleteItem = vi.fn();
    renderSidebar(treeOf(vi.fn()), null, { onSelect, onOpenPinned, onDeleteItem });

    rightClick('Second');
    await user.click(screen.getByRole('menuitem', { name: 'Open' }));
    rightClick('Second');
    await user.click(screen.getByRole('menuitem', { name: 'Open in a new tab' }));
    rightClick('Second');
    await user.click(screen.getByRole('menuitem', { name: 'Delete' }));

    expect(onSelect).toHaveBeenCalledWith(ROOT_B.id);
    expect(onOpenPinned).toHaveBeenCalledWith(ROOT_B.id);
    expect(onDeleteItem).toHaveBeenCalledWith(ROOT_B);
  });

  it('copies a link that opens the item in its workspace', async () => {
    const user = userEvent.setup();
    const writeText = vi.spyOn(navigator.clipboard, 'writeText').mockResolvedValue(undefined);
    renderSidebar(treeOf(vi.fn()));

    rightClick('Third');
    await user.click(screen.getByRole('menuitem', { name: 'Copy link' }));

    await waitFor(() => {
      expect(writeText).toHaveBeenCalledWith(
        `${window.location.origin}/w/${STUB_WORKSPACE.id}?item=${ROOT_C.id}`,
      );
    });
    writeText.mockRestore();
  });

  it('offers a nested row the move to the workspace root', async () => {
    const user = userEvent.setup();
    const move = vi.fn(() => Promise.resolve({ refusal: null }));
    renderSidebar(
      treeOf(move, [{ ...ROOT_A, hasChildren: true }, ROOT_B, CHILD], new Set([ROOT_A.id])),
    );
    await user.click(screen.getByRole('button', { name: 'Expand First' }));

    rightClick('Nested');
    await user.click(screen.getByRole('menuitem', { name: 'Move to workspace root' }));

    await waitFor(() => {
      expect(move).toHaveBeenCalledWith(CHILD.id, null, ROOT_B.id);
    });
  });

  it('offers Open beside, with its pointer shortcut, when another pane would fit', () => {
    renderSidebar(treeOf(vi.fn()));
    rightClick('First');
    const beside = screen.getByRole('menuitem', { name: 'Open beside' });
    expect(beside).toBeEnabled();
    expect(beside).toHaveTextContent(/Click/);
  });
  it('selects several rows with Shift+click or the row menu and offers one bar for them', async () => {
    const user = userEvent.setup();
    renderSidebar(treeOf(vi.fn()));
    const row = (title: string): HTMLElement => {
      const element = screen.getByRole('button', { name: new RegExp(`^${title}`) }).closest('li');
      if (!(element instanceof HTMLElement)) throw new Error(`no row for ${title}`);
      return element;
    };
    expect(screen.queryByRole('toolbar', { name: 'Selected items' })).not.toBeInTheDocument();

    await user.keyboard('{Shift>}');
    await user.click(screen.getByRole('button', { name: 'First' }));
    await user.click(screen.getByRole('button', { name: 'Third' }));
    await user.keyboard('{/Shift}');
    expect(screen.getByText('3 selected')).toBeVisible();

    fireEvent.contextMenu(within(row('Second')).getByRole('button', { name: /^Second/ }));
    await user.click(await screen.findByRole('menuitem', { name: 'Deselect' }));
    expect(screen.getByText('2 selected')).toBeVisible();

    await user.click(screen.getByRole('button', { name: 'Clear' }));
    expect(screen.queryByRole('toolbar', { name: 'Selected items' })).not.toBeInTheDocument();
  });

  it('opens in a new tab with Ctrl-click, selects with Shift-click and opens beside with Alt-click', async () => {
    const user = userEvent.setup();
    const onSelect = vi.fn();
    const onOpenPinned = vi.fn();
    const onOpenBeside = vi.fn();
    renderSidebar(treeOf(vi.fn()), null, { onSelect, onOpenPinned, onOpenBeside });

    await user.keyboard('{Control>}');
    await user.click(screen.getByRole('button', { name: 'Second' }));
    await user.keyboard('{/Control}');
    expect(onOpenPinned).toHaveBeenCalledWith(ROOT_B.id);
    expect(screen.queryByText('1 selected')).not.toBeInTheDocument();

    await user.keyboard('{Shift>}');
    await user.click(screen.getByRole('button', { name: 'First' }));
    await user.keyboard('{/Shift}');
    expect(screen.getByText('1 selected')).toBeVisible();
    expect(onSelect).not.toHaveBeenCalled();
    expect(onOpenBeside).not.toHaveBeenCalled();

    await user.keyboard('{Alt>}');
    await user.click(screen.getByRole('button', { name: 'Second' }));
    await user.keyboard('{/Alt}');
    expect(onOpenBeside).toHaveBeenCalledWith(ROOT_B.id);
    expect(screen.getByText('1 selected')).toBeVisible();
  });

  it('selects every shown row with Ctrl-A and clears with Escape', async () => {
    const user = userEvent.setup();
    renderSidebar(treeOf(vi.fn()));
    screen.getByRole('button', { name: 'First' }).focus();
    await user.keyboard('{Escape}');
    expect(screen.queryByRole('toolbar', { name: 'Selected items' })).not.toBeInTheDocument();

    await user.keyboard('{Control>}a{/Control}');
    expect(screen.getByText('3 selected')).toBeVisible();
    // Everything shown is selected, so there is nothing left to select.
    expect(screen.queryByRole('button', { name: /^Select all/ })).not.toBeInTheDocument();

    await user.keyboard('{Escape}');
    expect(screen.queryByRole('toolbar', { name: 'Selected items' })).not.toBeInTheDocument();
  });
});

describe.each(['desktop', 'mobile'] as const)(
  'hide-children choice in the %s tree menu',
  (view) => {
    const control = view === 'desktop' ? 'Expand First' : 'Browse children of First';
    const withChildren = { ...ROOT_A, hasChildren: true };

    beforeEach(() => {
      vi.stubGlobal('localStorage', memoryStorage());
      signedIn();
    });

    it('stores the choice with the item', async () => {
      const user = userEvent.setup();
      const setHideChildren = vi.fn().mockResolvedValue({ refusal: null });
      renderSidebar({ ...treeOf(vi.fn(), [withChildren, CHILD]), setHideChildren }, null, {}, view);
      expect(screen.getByRole('button', { name: control })).toBeVisible();
      rightClick('First');
      await user.click(screen.getByRole('menuitem', { name: 'Hide children in tree' }));
      expect(setHideChildren).toHaveBeenCalledWith(ROOT_A.id, true, null);
    });

    it('follows the stored value and offers to show them again', async () => {
      const user = userEvent.setup();
      const setHideChildren = vi.fn().mockResolvedValue({ refusal: null });
      renderSidebar(
        {
          ...treeOf(vi.fn(), [{ ...withChildren, hideChildren: true }, CHILD]),
          setHideChildren,
        },
        null,
        {},
        view,
      );
      expect(screen.getByRole('button', { name: 'First' })).toBeVisible();
      expect(screen.queryByRole('button', { name: control })).not.toBeInTheDocument();
      rightClick('First');
      await user.click(screen.getByRole('menuitem', { name: 'Show children in tree' }));
      expect(setHideChildren).toHaveBeenCalledWith(ROOT_A.id, false, true);
    });
  },
);

describe('adding a note inside a row', () => {
  const NEW_ID = 'eeeeeeee-1111-4111-8111-eeeeeeeeeeee';

  // The tree is a static stub, so the child Core would return is already in it, under a parent
  // that shows it once the row opens.
  const NEW: TreeItem = { ...ROOT_A, id: NEW_ID, title: 'Untitled note', parentId: ROOT_A.id };
  function addable(items: readonly TreeItem[] = [ROOT_A, ROOT_B, NEW]): {
    tree: WorkspaceTree;
    create: ReturnType<typeof vi.fn>;
    rename: ReturnType<typeof vi.fn>;
    remove: ReturnType<typeof vi.fn>;
  } {
    const create = vi.fn(() => Promise.resolve({ id: NEW_ID, refusal: null }));
    const rename = vi.fn(() => Promise.resolve({ refusal: null }));
    const remove = vi.fn(() => Promise.resolve({ refusal: null }));
    const tree = { ...treeOf(vi.fn(), items), create, rename, remove } as unknown as WorkspaceTree;
    return { tree, create, rename, remove };
  }

  beforeEach(() => {
    vi.stubGlobal('localStorage', memoryStorage());
    signedIn();
  });

  it('creates an untitled note inside the row and names it in place', async () => {
    const user = userEvent.setup();
    const { tree, create, rename } = addable();
    renderSidebar(tree);
    await user.click(screen.getByRole('button', { name: 'Add inside First' }));
    expect(create).toHaveBeenCalledWith(ROOT_A.id, 'Untitled note');
    const field = await screen.findByRole('textbox', { name: 'Name' });
    expect(field).toHaveFocus();
    await user.keyboard('Plans{Enter}');
    expect(rename).toHaveBeenCalledWith(NEW_ID, 'Plans');
  });

  it('keeps the default title on Escape', async () => {
    const user = userEvent.setup();
    const { tree, rename } = addable();
    renderSidebar(tree);
    await user.click(screen.getByRole('button', { name: 'Add inside First' }));
    await screen.findByRole('textbox', { name: 'Name' });
    await user.keyboard('Plans{Escape}');
    expect(rename).not.toHaveBeenCalled();
  });

  it('offers Undo that trashes the new note', async () => {
    const user = userEvent.setup();
    const { tree, remove } = addable();
    renderSidebar(tree);
    await user.click(screen.getByRole('button', { name: 'Add inside First' }));
    await user.click(await screen.findByRole('button', { name: 'Undo' }));
    expect(remove).toHaveBeenCalledWith(NEW_ID);
  });

  it('says why when the note could not be made', async () => {
    const user = userEvent.setup();
    const { tree, create } = addable();
    create.mockResolvedValue({ id: null, refusal: 'You cannot add here.' });
    renderSidebar(tree);
    await user.click(screen.getByRole('button', { name: 'Add inside First' }));
    expect(await screen.findByText('You cannot add here.')).toBeVisible();
    expect(screen.queryByRole('textbox', { name: 'Name' })).toBeNull();
  });

  it('does the same from the keyboard with Ctrl+Alt+N on a focused row', async () => {
    const { tree, create } = addable();
    renderSidebar(tree);
    fireEvent.keyDown(screen.getByRole('button', { name: 'First' }), {
      key: 'n',
      code: 'KeyN',
      ctrlKey: true,
      altKey: true,
    });
    await waitFor(() => {
      expect(create).toHaveBeenCalledWith(ROOT_A.id, 'Untitled note');
    });
  });

  it('is absent on rows that take no children', () => {
    const { tree } = addable([
      { ...ROOT_A, noChildren: true },
      { ...ROOT_B, type: 'chat' },
    ]);
    renderSidebar(tree);
    expect(screen.queryByRole('button', { name: /^Add inside/ })).toBeNull();
  });

  it('is on the phone browser row menu', async () => {
    const user = userEvent.setup();
    const { tree, create } = addable();
    renderSidebar(tree, null, {}, 'mobile');
    await user.click(screen.getByRole('button', { name: 'Actions for First' }));
    await user.click(screen.getByRole('menuitem', { name: 'Add a note inside' }));
    expect(create).toHaveBeenCalledWith(ROOT_A.id, 'Untitled note');
  });
});
