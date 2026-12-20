import { fireEvent, screen, within } from '@testing-library/react';
import type * as apiClient from '@nix/api-client';
import { StatusLine, UndoProvider } from '@nix/ui';
import { createNixClient, type NixClient } from '@nix/api-client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { aContainer, views } from '@nix/web-collections/testing/container-fixture';
import { renderAt as render } from '@nix/web-editor/testing/render-with-router';
import { aView } from '@nix/web-collections/testing/view-fixture';
import type { Item } from '@nix/web-collections/core/container-model';
import type { ContainerData } from '@nix/web-collections/core/use-container';
import { DriveView } from '../../../drive/drive-view';
import { ContainerView } from '../../../core/container-view';

/**
 * The drive view: a container's children as a file manager.
 *
 * Every test builds its own fake `NixClient` and its own fake `WorkspaceTree` rather than reaching
 * the real hooks - the drive fetches file facts lazily through the client (`fileByItem`) and moves
 * items through the tree (`move`), and a test about either wants to see exactly what was asked for
 * without a real network or a real workspace behind it.
 */

const WORKSPACE = 'a1000000-0000-4000-8000-000000000001';
const CONTAINER = 'c1000000-0000-4000-8000-000000000001';

function itemOf(overrides: Partial<Item> & { id: string; title: string }): Item {
  return {
    workspaceId: WORKSPACE,
    parentId: CONTAINER,
    type: 'note',
    hasChildren: false,
    seq: 1000,
    lifecycleState: 'active',
    properties: {},
    createdAt: '2026-01-01T00:00:00Z',
    updatedAt: '2026-01-01T00:00:00Z',
    ...overrides,
  };
}

const NOTE = itemOf({ id: 'i-note', title: 'Bravo note', type: 'note', seq: 1000 });
const FOLDER = itemOf({
  id: 'i-folder',
  title: 'Alpha folder',
  type: 'note',
  hasChildren: true,
  seq: 1500,
});
const FILE_A = itemOf({
  id: 'i-file-a',
  title: 'Charlie file',
  type: 'file',
  seq: 2000,
  updatedAt: '2026-02-01T00:00:00Z',
});
const FILE_B = itemOf({
  id: 'i-file-b',
  title: 'Delta file',
  type: 'file',
  seq: 2500,
  updatedAt: '2026-03-01T00:00:00Z',
});

function fileVersion(id: string, fileName: string, byteLength: number) {
  return {
    id,
    version: 1,
    fileName,
    mediaType: 'text/plain',
    byteLength,
    sha256: '1'.repeat(64),
    previewable: false,
    pixelWidth: null,
    pixelHeight: null,
    createdAt: '2026-02-01T00:00:00Z',
    current: true,
  };
}

function fileRecordFor(itemId: string, fileName: string, byteLength: number) {
  const version = fileVersion(`${itemId}-v1`, fileName, byteLength);
  return { itemId, workspaceId: WORKSPACE, current: version, versions: [version] };
}

const {
  breadcrumbsMock,
  childrenMock,
  moveMock,
  reloadMock,
  fetchFileContentMock,
  beginUploadMock,
  uploadAndCompleteFileMock,
} = vi.hoisted(() => ({
  breadcrumbsMock: vi.fn<(id: string) => unknown[]>(() => []),
  childrenMock: vi.fn<(id: string | null) => unknown[]>(() => []),
  moveMock: vi.fn<(itemId: string) => Promise<{ refusal: string | null }>>(() =>
    Promise.resolve({ refusal: null }),
  ),
  reloadMock: vi.fn(() => Promise.resolve()),
  fetchFileContentMock: vi.fn(() => Promise.resolve({ blob: new Blob(['x']) })),
  beginUploadMock: vi.fn((input: unknown) => ({ operation: 'files.upload.begin', body: input })),
  uploadAndCompleteFileMock: vi.fn(() =>
    Promise.resolve({
      itemId: 'new',
      workspaceId: 'a1000000-0000-4000-8000-000000000001',
      current: {
        id: 'new-v1',
        version: 1,
        fileName: 'new.txt',
        mediaType: 'text/plain',
        byteLength: 3,
        sha256: '1'.repeat(64),
        previewable: false,
        pixelWidth: null,
        pixelHeight: null,
        createdAt: '2026-02-01T00:00:00Z',
        current: true,
      },
      versions: [],
    }),
  ),
}));

vi.mock('@nix/web-workspaces/workspaces/workspace-context', () => ({
  useWorkspace: () => ({ workspaceId: WORKSPACE }),
  useOptionalWorkspace: () => null,
}));

vi.mock('@nix/web-collections/items/use-workspace-tree', () => ({
  useWorkspaceTree: () => ({
    status: 'ready',
    error: null,
    items: [],
    childrenOf: (id: string | null) => childrenMock(id),
    isExpanded: () => false,
    isLoadingChildren: () => false,
    isLocked: () => false,
    breadcrumbs: (id: string) => breadcrumbsMock(id),
    find: () => null,
    reveal: () => Promise.resolve(),
    revealOf: () => null,
    retryReveal: () => Promise.resolve(),
    isCreating: false,
    isSaving: false,
    toggle: () => Promise.resolve(),
    expand: () => Promise.resolve(),
    create: () => Promise.resolve({ id: null, refusal: null }),
    createStructured: () => Promise.resolve({ id: null, refusal: null }),
    rename: () => Promise.resolve(),
    move: moveMock,
    remove: () => Promise.resolve({ refusal: null }),
    restore: () => Promise.resolve({ refusal: null }),
    reload: () => Promise.resolve(),
  }),
}));

let client: NixClient;

vi.mock('@nix/web-platform/api/api-client-provider', () => ({
  useApiClient: () => client,
  useOptionalApiClient: () => null,
}));

vi.mock('@nix/api-client', async () => {
  const actual = await vi.importActual<typeof apiClient>('@nix/api-client');
  return {
    ...actual,
    files: {
      ...actual.files,
      beginUpload: beginUploadMock,
      uploadAndCompleteFile: uploadAndCompleteFileMock,
      fetchFileContent: fetchFileContentMock,
    },
  };
});

function fakeClient(): NixClient {
  return {
    cache: createNixClient({
      baseUrl: 'http://localhost',
      tokens: {
        getAccessToken: () => Promise.resolve(null),
        refreshAccessToken: () => Promise.resolve(null),
      },
    }).cache,
    query: vi.fn((endpoint: { operation: string; path: string }) => {
      if (endpoint.operation === 'files.get') {
        if (endpoint.path.includes(FILE_A.id))
          return Promise.resolve(fileRecordFor(FILE_A.id, 'notes.txt', 128));
        if (endpoint.path.includes(FILE_B.id))
          return Promise.resolve(fileRecordFor(FILE_B.id, 'report.csv', 4096));
        return Promise.reject(new Error(`Unexpected file id in ${endpoint.path}`));
      }
      return Promise.reject(new Error(`Unexpected query ${endpoint.operation}`));
    }),
    execute: vi.fn(() => Promise.resolve({ id: 'upload-id' })),
  } as unknown as NixClient;
}

function driveOf(options: {
  readonly items: readonly Item[];
  readonly onOpen?: (id: string) => void;
  readonly layout?: string;
  readonly sortDescending?: boolean;
}) {
  const container: ContainerData = aContainer({
    itemId: null, // a workspace root: no "Parent" destination to resolve
    children: [...options.items],
    reload: reloadMock,
  });

  return (
    <DriveView
      container={container}
      view={aView({
        kind: 'drive',
        layout: options.layout ?? 'list',
        sortBy: options.sortDescending === undefined ? null : 'title',
        sortDescending: options.sortDescending ?? false,
      })}
      onOpen={options.onOpen ?? (() => undefined)}
    />
  );
}

function driveProps(items: readonly Item[], onOpen: (id: string) => void) {
  return {
    container: aContainer({ itemId: null, children: [...items] }),
    view: aView({ kind: 'drive', layout: 'list' }),
    onOpen,
  };
}

function selectableDriveOf(options: {
  readonly items: readonly Item[];
  readonly onOpen?: (id: string) => void;
  readonly onOpenBeside?: (id: string) => void;
  readonly layout?: string;
}) {
  return (
    <ContainerView
      container={aContainer({ itemId: null, children: [...options.items], reload: reloadMock })}
      view={aView({ kind: 'drive', layout: options.layout ?? 'list' })}
      onOpen={options.onOpen ?? (() => undefined)}
      onOpenBeside={options.onOpenBeside}
    />
  );
}

beforeEach(() => {
  client = fakeClient();
  breadcrumbsMock.mockReset();
  breadcrumbsMock.mockImplementation(() => []);
  childrenMock.mockReset();
  childrenMock.mockImplementation(() => []);
  moveMock.mockReset();
  moveMock.mockImplementation(() => Promise.resolve({ refusal: null }));
  reloadMock.mockClear();
  fetchFileContentMock.mockClear();
  beginUploadMock.mockClear();
  uploadAndCompleteFileMock.mockClear();
  Object.defineProperty(URL, 'createObjectURL', {
    configurable: true,
    value: vi.fn(() => 'blob:nix-drive'),
  });
  Object.defineProperty(URL, 'revokeObjectURL', {
    configurable: true,
    value: vi.fn(),
  });
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('the drive view', () => {
  it.each(['list', 'grid'])(
    'offers item actions from the %s entry context menu',
    async (layout) => {
      const onOpen = vi.fn();
      render(selectableDriveOf({ items: [NOTE, FOLDER], onOpen, layout }));

      fireEvent.contextMenu(await screen.findByRole('button', { name: NOTE.title }), {
        clientX: 10,
        clientY: 10,
      });
      const menu = screen.getByRole('menu', { name: `${NOTE.title} actions` });
      fireEvent.click(within(menu).getByRole('menuitem', { name: 'Select' }));
      expect(screen.getByRole('checkbox', { name: `Select ${NOTE.title}` })).toBeChecked();

      fireEvent.keyDown(screen.getByRole('button', { name: NOTE.title }), {
        key: 'F10',
        shiftKey: true,
      });
      fireEvent.click(screen.getByRole('menuitem', { name: 'Open' }));
      expect(onOpen).toHaveBeenCalledWith(NOTE.id);
    },
  );

  it('downloads a file from its context menu without selecting other files', async () => {
    render(driveOf({ items: [FILE_A, FILE_B] }));
    fireEvent.contextMenu(screen.getByRole('button', { name: FILE_A.title }), {
      clientX: 10,
      clientY: 10,
    });
    fireEvent.click(screen.getByRole('menuitem', { name: 'Download' }));
    await vi.waitFor(() => {
      expect(fetchFileContentMock).toHaveBeenCalledOnce();
    });
    expect(fetchFileContentMock).toHaveBeenCalledWith(client, FILE_A.id);
  });

  it('offers the same actions from a visible button on every row, for touch', async () => {
    render(driveOf({ items: [FILE_A, FILE_B] }));
    fireEvent.click(screen.getByRole('button', { name: `Actions for ${FILE_A.title}` }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Download' }));
    await vi.waitFor(() => {
      expect(fetchFileContentMock).toHaveBeenCalledWith(client, FILE_A.id);
    });
  });

  it('picks a file icon from the file type and shows the size in its row', async () => {
    render(driveOf({ items: [FILE_A, FILE_B] }));

    const rowOf = (name: string): HTMLElement => {
      const row = screen.getByRole('button', { name }).closest('tr');
      if (row === null) throw new Error('The row did not render inside a <tr>.');
      return row;
    };
    await vi.waitFor(() => {
      expect(rowOf('Charlie file').querySelector('.lucide-file-text')).not.toBeNull();
    });
    expect(rowOf('Delta file').querySelector('.lucide-sheet')).not.toBeNull();
    // Size is a column now, not something to ask for.
    expect(within(rowOf('Charlie file')).getAllByText('128 B').length).toBeGreaterThan(0);

    fireEvent.click(screen.getByRole('button', { name: `Actions for ${FILE_A.title}` }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Details' }));
    expect(await screen.findByRole('status')).toHaveTextContent(/TXT · 128 B/);
  });

  it('sorts by name ascending by default and reverses on a second click', () => {
    render(driveOf({ items: [FILE_B, NOTE, FOLDER] }));

    const names = () =>
      screen
        .getAllByRole('button', { name: /^\w+ (note|folder|file)$/i })
        .map((b) => b.textContent);
    expect(names()).toEqual(['Alpha folder', 'Bravo note', 'Delta file']);

    fireEvent.click(screen.getByRole('button', { name: /^Name/ }));
    expect(names()).toEqual(['Delta file', 'Bravo note', 'Alpha folder']);
  });

  it('starts from the sort saved on the view record', () => {
    render(driveOf({ items: [FILE_B, NOTE, FOLDER], sortDescending: true }));

    const names = screen
      .getAllByRole('button', { name: /^\w+ (note|folder|file)$/i })
      .map((b) => b.textContent);
    expect(names).toEqual(['Delta file', 'Bravo note', 'Alpha folder']);
  });

  it('narrows the rows with the title search', () => {
    render(driveOf({ items: [FILE_B, NOTE, FOLDER] }), '/?search=bravo');

    expect(screen.getByRole('button', { name: 'Bravo note' })).toBeVisible();
    expect(screen.queryByRole('button', { name: 'Alpha folder' })).toBeNull();
  });

  it('orders by the sort chosen in the view options, and a header click takes over', () => {
    render(driveOf({ items: [FILE_B, NOTE, FOLDER] }), '/?sort=title&dir=descending');

    const names = () =>
      screen
        .getAllByRole('button', { name: /^\w+ (note|folder|file)$/i })
        .map((b) => b.textContent);
    expect(names()).toEqual(['Delta file', 'Bravo note', 'Alpha folder']);

    fireEvent.click(screen.getByRole('button', { name: /^Name/ }));
    expect(names()).toEqual(['Alpha folder', 'Bravo note', 'Delta file']);
  });

  it('uses the shared selection tray and downloads only selected files', async () => {
    render(selectableDriveOf({ items: [NOTE, FILE_A, FILE_B] }));

    fireEvent.click(screen.getByRole('checkbox', { name: `Select ${NOTE.title}` }));
    fireEvent.click(screen.getByRole('checkbox', { name: `Select ${FILE_A.title}` }));
    const tray = screen.getByRole('toolbar', { name: 'Selected items' });
    expect(within(tray).getByText('2 selected')).toBeVisible();
    expect(within(tray).getByRole('button', { name: 'Select all 3' })).toBeVisible();
    expect(within(tray).getByRole('button', { name: 'Clear' })).toBeVisible();

    fireEvent.click(within(tray).getByRole('button', { name: 'Download' }));

    await vi.waitFor(() => {
      expect(fetchFileContentMock).toHaveBeenCalledOnce();
    });
    expect(fetchFileContentMock).toHaveBeenCalledWith(client, FILE_A.id);
  });

  it('uses the shared Cmd/Ctrl-click, Shift-range, and Select all selection gestures', () => {
    render(selectableDriveOf({ items: [FOLDER, NOTE, FILE_A] }));

    fireEvent.click(screen.getByRole('button', { name: FOLDER.title }), { ctrlKey: true });
    fireEvent.click(screen.getByRole('button', { name: FILE_A.title }), { shiftKey: true });
    expect(screen.getByRole('toolbar', { name: 'Selected items' })).toHaveTextContent('3 selected');

    fireEvent.click(screen.getByRole('button', { name: 'Clear' }));
    fireEvent.keyDown(screen.getByRole('button', { name: NOTE.title }), {
      key: 'a',
      ctrlKey: true,
    });
    expect(screen.getByRole('toolbar', { name: 'Selected items' })).toHaveTextContent('3 selected');
  });

  it.each(['list', 'grid'])('opens the correct %s item beside with Alt-click', (layout) => {
    const onOpen = vi.fn();
    const onOpenBeside = vi.fn();
    render(selectableDriveOf({ items: [NOTE], onOpen, onOpenBeside, layout }));
    fireEvent.click(screen.getByRole('button', { name: NOTE.title }), { altKey: true });
    expect(onOpenBeside).toHaveBeenCalledWith(NOTE.id);
    expect(onOpen).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: NOTE.title }));
    expect(onOpen).toHaveBeenCalledWith(NOTE.id);
  });

  it('keeps selected rows together when dragging them onto a drive folder', async () => {
    render(selectableDriveOf({ items: [FOLDER, NOTE, FILE_A] }));

    fireEvent.click(screen.getByRole('checkbox', { name: `Select ${NOTE.title}` }));
    fireEvent.click(screen.getByRole('checkbox', { name: `Select ${FILE_A.title}` }));
    const source = screen.getByRole('button', { name: FILE_A.title }).closest('tr');
    const target = screen.getByRole('button', { name: FOLDER.title }).closest('tr');
    if (source === null || target === null) throw new Error('Drive rows must be table rows.');
    const dataTransfer = { effectAllowed: '', setData: vi.fn() };

    fireEvent.dragStart(source, { dataTransfer });
    fireEvent.dragOver(target, { dataTransfer });
    fireEvent.drop(target, { dataTransfer });

    await vi.waitFor(() => {
      expect(moveMock).toHaveBeenCalledTimes(2);
    });
    expect(moveMock).toHaveBeenCalledWith(NOTE.id, FOLDER.id, null);
    expect(moveMock).toHaveBeenCalledWith(FILE_A.id, FOLDER.id, null);
  });

  it('uploads files chosen through the Upload button, for a device with no drag-and-drop', async () => {
    render(driveOf({ items: [NOTE] }));

    const file = new File(['hello'], 'picked.txt', { type: 'text/plain' });
    const input = screen.getByLabelText('Files to upload', { selector: 'input' });
    fireEvent.change(input, { target: { files: [file] } });

    await vi.waitFor(() => {
      expect(beginUploadMock).toHaveBeenCalledWith(
        expect.objectContaining({ workspaceId: WORKSPACE, parentId: null, fileName: 'picked.txt' }),
      );
    });
    expect(uploadAndCompleteFileMock).toHaveBeenCalled();
    await vi.waitFor(() => {
      expect(reloadMock).toHaveBeenCalled();
    });
  });

  it('runs uploads through a bounded pool, never more than 3 at once', async () => {
    let active = 0;
    let peakActive = 0;
    uploadAndCompleteFileMock.mockImplementation(
      () =>
        new Promise((resolve) => {
          active += 1;
          peakActive = Math.max(peakActive, active);
          setTimeout(() => {
            active -= 1;
            resolve({
              itemId: 'new',
              workspaceId: WORKSPACE,
              current: fileVersion('new-v1', 'new.txt', 3),
              versions: [],
            });
          }, 0);
        }),
    );
    render(driveOf({ items: [NOTE] }));

    const files = Array.from(
      { length: 6 },
      (_, index) => new File(['x'], `picked-${String(index)}.txt`, { type: 'text/plain' }),
    );
    const input = screen.getByLabelText('Files to upload', { selector: 'input' });
    fireEvent.change(input, { target: { files } });

    await vi.waitFor(() => {
      expect(uploadAndCompleteFileMock).toHaveBeenCalledTimes(6);
    });
    expect(peakActive).toBeLessThanOrEqual(3);
    expect(peakActive).toBeGreaterThan(1);
    await vi.waitFor(() => {
      expect(reloadMock).toHaveBeenCalled();
    });
  });

  it('uploads OS files dropped onto the view into this container', async () => {
    const { container: root } = render(driveOf({ items: [NOTE] }));

    const region = root.firstElementChild;
    if (region === null) throw new Error('The drive rendered nothing to drop onto.');
    const file = new File(['hello'], 'hello.txt', { type: 'text/plain' });
    const dataTransfer = {
      files: [file],
      types: ['Files'],
      items: [{ kind: 'file' }],
    };

    fireEvent.drop(region, { dataTransfer });

    await vi.waitFor(() => {
      expect(beginUploadMock).toHaveBeenCalledWith(
        expect.objectContaining({ workspaceId: WORKSPACE, parentId: null, fileName: 'hello.txt' }),
      );
    });
    expect(uploadAndCompleteFileMock).toHaveBeenCalled();
    await vi.waitFor(() => {
      expect(reloadMock).toHaveBeenCalled();
    });
  });

  it('lists each upload with its own outcome and retries only the failed one', async () => {
    uploadAndCompleteFileMock.mockImplementationOnce(() => Promise.reject(new Error('boom')));
    render(driveOf({ items: [NOTE] }));

    const files = [
      new File(['x'], 'bad.txt', { type: 'text/plain' }),
      new File(['y'], 'good.txt', { type: 'text/plain' }),
    ];
    const input = screen.getByLabelText('Files to upload', { selector: 'input' });
    fireEvent.change(input, { target: { files } });

    const retry = await screen.findByRole('button', { name: 'Retry bad.txt' });
    expect(screen.getByText('1 of 2 uploaded')).toBeInTheDocument();
    expect(screen.getByText(/Failed: the upload was refused/)).toBeInTheDocument();
    expect(uploadAndCompleteFileMock).toHaveBeenCalledTimes(2);

    fireEvent.click(retry);
    await vi.waitFor(() => {
      expect(screen.getByText('2 of 2 uploaded')).toBeInTheDocument();
    });
    expect(uploadAndCompleteFileMock).toHaveBeenCalledTimes(3);
    expect(screen.queryByRole('button', { name: /^Retry/ })).toBeNull();
  });

  it('undoes a move by moving the items back to where they were', async () => {
    render(
      <UndoProvider>
        <StatusLine />
        {selectableDriveOf({ items: [FOLDER, NOTE] })}
      </UndoProvider>,
    );

    const source = screen.getByRole('button', { name: NOTE.title }).closest('tr');
    const target = screen.getByRole('button', { name: FOLDER.title }).closest('tr');
    if (source === null || target === null) throw new Error('Drive rows must be table rows.');
    const dataTransfer = { effectAllowed: '', setData: vi.fn() };
    fireEvent.dragStart(source, { dataTransfer });
    fireEvent.dragOver(target, { dataTransfer });
    fireEvent.drop(target, { dataTransfer });

    await vi.waitFor(() => {
      expect(moveMock).toHaveBeenCalledWith(NOTE.id, FOLDER.id, null);
    });
    fireEvent.click(await screen.findByRole('button', { name: /Undo/ }));
    await vi.waitFor(() => {
      expect(moveMock).toHaveBeenCalledWith(NOTE.id, CONTAINER, null);
    });
  });

  it('shows Kind and Size columns that sort from the header, and kind and size on tiles', async () => {
    render(driveOf({ items: [FILE_B, FILE_A] }));
    await vi.waitFor(() => {
      expect(screen.getAllByText('4.0 KiB').length).toBeGreaterThan(0);
    });
    const names = () =>
      screen.getAllByRole('button', { name: /^\w+ file$/i }).map((b) => b.textContent);
    expect(screen.getByRole('button', { name: /^Kind/ })).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: /^Size/ }));
    expect(names()).toEqual(['Charlie file', 'Delta file']);
    fireEvent.click(screen.getByRole('button', { name: /^Size/ }));
    expect(names()).toEqual(['Delta file', 'Charlie file']);
  });

  it('puts kind, size and a folder item count on grid tiles', async () => {
    childrenMock.mockImplementation((id) => (id === FOLDER.id ? [{ id: 'a' }, { id: 'b' }] : []));
    render(driveOf({ items: [FOLDER, FILE_A], layout: 'grid' }));
    await vi.waitFor(() => {
      expect(screen.getByText(/TXT · 128 B/)).toBeVisible();
    });
    expect(screen.getByText(/Note · 2 items/)).toBeVisible();
  });

  it('shows the path with Up and opens a step', () => {
    const onOpen = vi.fn();
    breadcrumbsMock.mockImplementation(() => [
      { id: 'top', title: 'Photos' },
      { id: 'mid', title: 'Trips' },
      { id: CONTAINER, title: 'Lisbon' },
    ]);
    render(
      <DriveView
        {...driveProps([NOTE], onOpen)}
        container={aContainer({ itemId: CONTAINER, children: [NOTE] })}
      />,
    );
    const path = screen.getByRole('navigation', { name: 'Folder path' });
    fireEvent.click(within(path).getByRole('button', { name: 'Photos' }));
    expect(onOpen).toHaveBeenLastCalledWith('top');
    fireEvent.click(within(path).getByRole('button', { name: 'Up one level' }));
    expect(onOpen).toHaveBeenLastCalledWith('mid');
    expect(within(path).getByText('Lisbon').parentElement).toHaveAttribute('aria-current', 'page');
  });

  it('saves the layout, and the sort with its reverse, on the view', async () => {
    const setViews = vi.fn(() => Promise.resolve(null));
    const saved = aView({ kind: 'drive', layout: 'list' });
    render(
      <DriveView
        container={aContainer({
          itemId: null,
          children: [FILE_A, FILE_B],
          views: views([saved]),
          setViews,
        })}
        view={saved}
        onOpen={() => undefined}
      />,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Grid' }));
    await vi.waitFor(() => {
      expect(setViews).toHaveBeenCalledWith([expect.objectContaining({ layout: 'grid' })]);
    });
    fireEvent.change(screen.getByRole('combobox', { name: 'Sort by' }), {
      target: { value: 'size' },
    });
    fireEvent.click(screen.getByRole('button', { name: /reverse/ }));
    await vi.waitFor(() => {
      expect(setViews).toHaveBeenLastCalledWith([
        expect.objectContaining({ sortBy: 'size', sortDescending: true }),
      ]);
    });
  });

  it('keeps a hidden column out of the order: a compact page still names the sort', () => {
    render(driveOf({ items: [FILE_B, FILE_A] }));
    expect(screen.getByRole('combobox', { name: 'Sort by' })).toHaveValue('name');
  });

  it.each(['list', 'grid'])(
    'previews a file from its button in %s, steps and returns focus',
    async (layout) => {
      const onOpen = vi.fn();
      render(driveOf({ items: [NOTE, FILE_A, FILE_B], layout, onOpen }));
      expect(screen.queryByRole('button', { name: `Preview ${NOTE.title}` })).toBeNull();
      fireEvent.click(screen.getByRole('button', { name: `Preview ${FILE_A.title}` }));
      const dialog = await screen.findByRole('dialog', { name: FILE_A.title });
      expect(within(dialog).getByText('1 of 2')).toBeVisible();
      fireEvent.click(within(dialog).getByRole('button', { name: 'Next file' }));
      expect(await screen.findByRole('dialog', { name: FILE_B.title })).toBeVisible();
      fireEvent.click(screen.getByRole('button', { name: 'Previous file' }));
      expect(await screen.findByRole('dialog', { name: FILE_A.title })).toBeVisible();
      fireEvent(screen.getByRole('dialog'), new Event('cancel', { cancelable: true }));
      await vi.waitFor(() => {
        expect(screen.queryByRole('dialog')).toBeNull();
        expect(screen.getByRole('button', { name: FILE_A.title })).toHaveFocus();
      });
    },
  );

  it('opens the quick look with Space on a focused file and not on a note', async () => {
    render(driveOf({ items: [NOTE, FILE_A] }));
    fireEvent.keyDown(screen.getByRole('button', { name: NOTE.title }), { key: ' ' });
    expect(screen.queryByRole('dialog')).toBeNull();
    fireEvent.keyDown(screen.getByRole('button', { name: FILE_A.title }), { key: ' ' });
    expect(await screen.findByRole('dialog', { name: FILE_A.title })).toBeVisible();
  });

  it('selects every row from the header checkbox and clears it again', () => {
    render(selectableDriveOf({ items: [NOTE, FILE_A, FILE_B] }));
    fireEvent.click(screen.getByRole('checkbox', { name: 'Select all' }));
    expect(screen.getByRole('toolbar', { name: 'Selected items' })).toHaveTextContent('3 selected');
    fireEvent.click(screen.getByRole('checkbox', { name: 'Select all' }));
    expect(screen.queryByRole('toolbar', { name: 'Selected items' })).toBeNull();
  });
});
