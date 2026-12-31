import { checkUndo } from '../core/property-undo';
import { Button, Icon, Text, cn, useUndo, type MenuEntry } from '@nix/ui';
import { Download, Info, Upload } from 'lucide-react';
import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type ChangeEvent,
  type DragEvent,
  type ReactNode,
} from 'react';

import {
  ShownItems,
  useOptionalItemSelection,
} from '@nix/web-collections/core/item-selection-context';
import { CreateItemControl } from '../core/create-item-control';
import { drawable, useViewChrome } from '../core/view-chrome';
import { useViewState } from '@nix/web-collections/core/view-state';
import { useItemContextActions } from '@nix/web-collections/core/use-item-context-actions';
import type { Item, View } from '@nix/web-collections/core/container-model';
import { useWorkspaceTree } from '@nix/web-collections/items/use-workspace-tree';
import type { ViewRendererProps } from '../core/view-kinds';
import { isDriveContainerCandidate } from './drive-icons';
import { DriveDownloadAction } from './drive-download-action';
import { DriveCrumbs } from './drive-crumbs';
import { DriveGrid } from './drive-grid';
import { DriveQuickLook } from './drive-quick-look';
import { DriveToolbar } from './drive-toolbar';
import { rowDetail } from './drive-rows';
import { DriveUploads } from './drive-uploads';
import { resolveLayout, type DriveLayout } from './drive-layout';
import { compareRows, savedSort, sortFields, type SortKey, type SortState } from './drive-sort';
import { DriveTable } from './drive-table';
import { useDriveFileInfo } from './use-drive-file-info';
import { useDriveTransfers } from './use-drive-transfers';

/**
 * The drive: a container's children as a file manager, list or grid.
 *
 * Issue #54's shape - a drive is a *view* over any container's children, not a kind of item, so
 * this component is exactly one more entry in `VIEW_KINDS` and touches nothing about what an item
 * can be. Two things every other view here does not need: it fetches file facts (size, media
 * type) itself, lazily, because `Item` does not carry them (`use-drive-file-info.ts`); and it is
 * the one view whose rows can be dragged into each other rather than only into the sidebar.
 */

const NO_ITEMS: readonly Item[] = [];

export function DriveView(props: ViewRendererProps): ReactNode {
  const { container, view, onOpen } = props;
  const itemActions = useItemContextActions(onOpen);
  const selection = useOptionalItemSelection();
  const setTrayActions = selection?.setTrayActions;

  const layout = resolveLayout(view.layout);
  const tree = useWorkspaceTree();
  const undo = useUndo();
  const root = useRef<HTMLDivElement>(null);
  const [previewId, setPreviewId] = useState<string | null>(null);

  // The saved sort (the editor's "Sort by") is where a session starts; header clicks then only
  // change this session's order, as they do in the other views.
  const [sort, setSort] = useState<SortState>(() => savedSort(view));

  const [status, setStatus] = useState<string | null>(null);
  const [dropTargetRoot, setDropTargetRoot] = useState(false);
  const [dropTargetRow, setDropTargetRow] = useState<string | null>(null);
  const [dragging, setDragging] = useState<readonly string[] | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);

  const fileItemIds = useMemo(
    () => container.children.filter((item) => item.type === 'file').map((item) => item.id),
    [container.children],
  );
  const fileInfo = useDriveFileInfo(fileItemIds);

  const viewState = useViewState();
  // Search, address filters and the view's saved filters narrow the rows like any other view. A
  // sort chosen in the view options orders them; otherwise the column headers do.
  const chrome = useViewChrome({
    container,
    viewState,
    subject: 'this drive',
    drawable: drawable(null),
    emptyTitle: 'Nothing in here yet',
    emptyDetail: 'Items added to this one, or files dropped onto this drive, appear here.',
    filtered: (total) => ({
      title: 'No items match the filters',
      detail: `This holds ${String(total)} ${total === 1 ? 'item' : 'items'}. The filters in the address are hiding ${total === 1 ? 'it' : 'all of them'}.`,
    }),
    savedRules: view.filters,
    view,
    sortBy: viewState.sortBy,
    descending: viewState.direction === 'descending',
  });
  const visible = chrome.kind === 'items' ? chrome.items : NO_ITEMS;
  const optionsSort = viewState.sortBy !== null;

  const rows = useMemo(
    () => (optionsSort ? visible : [...visible].sort((a, b) => compareRows(a, b, sort, fileInfo))),
    [visible, optionsSort, sort, fileInfo],
  );

  const savedView = container.views?.views.some((candidate) => candidate.id === view.id) === true;

  /** A change to this view's saved settings, undoable; the view editor writes the same fields. */
  async function changeView(change: Partial<View>, describe: string): Promise<void> {
    const prior = Object.fromEntries(
      Object.keys(change).map((key) => [key, view[key as keyof View]]),
    );
    const write = (values: Partial<View>) =>
      container.setViews(
        (container.views?.views ?? []).map((candidate) =>
          candidate.id === view.id ? { ...candidate, ...values } : candidate,
        ),
      );
    const refusal = await write(change);
    setStatus(refusal);
    if (refusal === null)
      undo.push(describe, async () => {
        checkUndo(await write(prior));
      });
  }

  // The toolbar's Sort and a header click are one thing: it orders this session at once and, on a
  // saved view, is kept like the editor's "Sort by".
  function applySort(next: SortState): void {
    if (optionsSort) viewState.clearSort();
    setSort(next);
    if (savedView) void changeView(sortFields(next), `Sorted by ${next.key}`);
  }

  function changeSort(key: SortKey): void {
    // A header click takes over from the sort chosen in the view options, starting ascending.
    if (optionsSort || sort.key !== key) applySort({ key, direction: 'ascending' });
    else
      applySort({
        key,
        direction: sort.direction === 'ascending' ? 'descending' : 'ascending',
      });
  }

  const childCounts = useMemo(
    () =>
      new Map(
        rows.flatMap((row) => (row.hasChildren ? [[row.id, tree.childrenOf(row.id).length]] : [])),
      ),
    [rows, tree],
  );
  const path = container.itemId === null ? [] : tree.breadcrumbs(container.itemId);
  const files = rows.filter((row) => row.type === 'file');

  function closePreview(itemId: string): void {
    setPreviewId(null);
    // After the dialog has handed focus back to where it was opened from.
    setTimeout(() => {
      root.current
        ?.querySelector<HTMLElement>(`[data-drive-open="${CSS.escape(itemId)}"]`)
        ?.focus();
    }, 0);
  }
  const { downloadItems, uploadFiles, moveItems, uploads, retryUpload, dismissUploads } =
    useDriveTransfers(container, setStatus);

  useEffect(() => {
    if (setTrayActions === undefined) return;
    setTrayActions(<DriveDownloadAction rows={rows} onDownload={downloadItems} />);
    return () => {
      setTrayActions(null);
    };
  }, [downloadItems, rows, setTrayActions]);

  function pickFiles(): void {
    fileInputRef.current?.click();
  }

  function onFileInputChange(event: ChangeEvent<HTMLInputElement>): void {
    const { files } = event.currentTarget;
    event.currentTarget.value = '';
    if (files !== null && files.length > 0) void uploadFiles(files);
  }

  function onRootDragOver(event: DragEvent<HTMLDivElement>): void {
    if (dragging !== null) return; // an internal row drag, not an OS file drop
    if (event.dataTransfer.types.includes('Files')) {
      event.preventDefault();
      setDropTargetRoot(true);
    }
  }

  function onRootDrop(event: DragEvent<HTMLDivElement>): void {
    setDropTargetRoot(false);
    if (dragging !== null) return;
    if (event.dataTransfer.files.length === 0) return;
    event.preventDefault();
    void uploadFiles(event.dataTransfer.files);
  }

  function onRowDragStart(item: Item, event: DragEvent<HTMLElement>): void {
    const ids = selection?.selected.has(item.id) === true ? [...selection.selected] : [item.id];
    setDragging(ids);
    event.dataTransfer.effectAllowed = 'move';
    event.dataTransfer.setData('text/plain', ids.join(','));
  }

  function onRowDragEnd(): void {
    setDragging(null);
    setDropTargetRow(null);
  }

  function onRowDragOver(item: Item, event: DragEvent<HTMLElement>): void {
    if (dragging === null || !isDriveContainerCandidate(item) || dragging.includes(item.id)) return;
    event.preventDefault();
    setDropTargetRow(item.id);
  }

  function onRowDrop(item: Item, event: DragEvent<HTMLElement>): void {
    event.preventDefault();
    const ids = dragging;
    setDragging(null);
    setDropTargetRow(null);
    if (ids === null || ids.includes(item.id) || !isDriveContainerCandidate(item)) return;
    void moveItems(ids, item.id);
  }

  function rowContextMenu(item: Item): MenuEntry[] {
    return itemActions(item.id, item.title, [
      {
        label: 'Details',
        icon: Info,
        onSelect: () => {
          setStatus(`${item.title || 'Untitled'}: ${rowDetail(item, fileInfo.get(item.id))}`);
        },
      },
      ...(item.type === 'file'
        ? [
            {
              label: 'Download',
              icon: Download,
              onSelect: () => {
                void downloadItems([item]);
              },
            },
          ]
        : []),
    ]);
  }

  // Out of the tab order and the a11y tree: the Upload button is the control, and a focusable but
  // invisible input is a focus ring nobody can see. This is the one file input for the whole
  // drive, so it works from a phone, which has no drag-and-drop to fall back on.
  const fileInput = (
    <input
      ref={fileInputRef}
      type="file"
      multiple
      className="sr-only"
      tabIndex={-1}
      aria-hidden="true"
      aria-label="Files to upload"
      onChange={onFileInputChange}
    />
  );
  const uploadButton = (
    <Button variant="secondary" onClick={pickFiles}>
      <Icon icon={Upload} size="sm" />
      Upload
    </Button>
  );

  return (
    <div
      ref={root}
      className={cn(
        '@container/drive flex min-h-0 min-w-0 flex-col gap-3',
        dropTargetRoot && 'outline-2 -outline-offset-2 outline-accent',
      )}
      onKeyDownCapture={(event) => {
        const target = event.target;
        if (!(target instanceof HTMLElement) || !target.matches('[data-drive-open]')) return;
        if (event.key !== ' ' || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey)
          return;
        // Space keeps toggling a selection already under way; with none it is quick look.
        const id = target.getAttribute('data-drive-open');
        if ((selection?.selected.size ?? 0) > 0 || !files.some((file) => file.id === id)) return;
        event.preventDefault();
        event.stopPropagation();
        setPreviewId(id);
      }}
      onKeyUpCapture={(event) => {
        // Some browsers click a button on Space's keyup whatever keydown did.
        if (
          event.key === ' ' &&
          (selection?.selected.size ?? 0) === 0 &&
          event.target instanceof HTMLElement &&
          event.target.matches('[data-drive-open]')
        )
          event.preventDefault();
      }}
      onDragOver={onRootDragOver}
      onDragLeave={() => {
        setDropTargetRoot(false);
      }}
      onDrop={onRootDrop}
    >
      {fileInput}

      {status !== null ? (
        <Text variant="note" tone="muted" role="status">
          {status}
        </Text>
      ) : null}

      <DriveUploads
        uploads={uploads}
        onRetry={(id) => {
          void retryUpload(id);
        }}
        onDismiss={dismissUploads}
      />

      {chrome.kind === 'chrome' ? (
        <>
          {chrome.node}
          {container.status === 'ready' && container.children.length === 0 ? (
            <div className="flex flex-wrap gap-2">
              <CreateItemControl label="Add the first item" onCreate={container.create} />
              {uploadButton}
            </div>
          ) : null}
        </>
      ) : (
        <>
          {chrome.notice}
          <ShownItems ids={rows.map((row) => row.id)} />
          <DriveCrumbs path={path} onOpen={onOpen} />

          {/* Above the list, so Upload is in reach on a phone without scrolling past every file. */}
          <div className="flex flex-wrap items-center gap-2">
            <CreateItemControl label="Add an item" onCreate={container.create} />
            {uploadButton}
            <DriveToolbar
              layout={layout}
              onLayout={
                savedView
                  ? (next: DriveLayout) => {
                      void changeView({ layout: next }, `Changed layout to ${next}`);
                    }
                  : null
              }
              sort={sort}
              onSort={applySort}
            />
          </div>

          {layout === 'grid' ? (
            <DriveGrid
              rows={rows}
              childCounts={childCounts}
              onPreview={setPreviewId}
              fileInfo={fileInfo}
              dropTargetRow={dropTargetRow}
              onOpen={onOpen}
              rowContextMenu={rowContextMenu}
              onDragStart={onRowDragStart}
              onDragOver={onRowDragOver}
              onDragEnd={onRowDragEnd}
              onDrop={onRowDrop}
            />
          ) : (
            <DriveTable
              rows={rows}
              childCounts={childCounts}
              onPreview={setPreviewId}
              fileInfo={fileInfo}
              sort={sort}
              dropTargetRow={dropTargetRow}
              onOpen={onOpen}
              rowContextMenu={rowContextMenu}
              onChangeSort={changeSort}
              onDragStart={onRowDragStart}
              onDragOver={onRowDragOver}
              onDragEnd={onRowDragEnd}
              onDrop={onRowDrop}
            />
          )}
        </>
      )}
      {previewId === null ? null : (
        <DriveQuickLook
          files={files}
          itemId={previewId}
          fileInfo={fileInfo}
          onStep={setPreviewId}
          onOpen={onOpen}
          onDownload={(item) => {
            void downloadItems([item]);
          }}
          onClose={() => {
            closePreview(previewId);
          }}
        />
      )}
    </div>
  );
}
