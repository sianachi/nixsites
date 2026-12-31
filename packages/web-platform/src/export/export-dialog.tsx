import { exports as exportResources, items, isNixApiError, type Export } from '@nix/api-client';
import { Button, Checkbox, Dialog, Field, Segmented, Select, Text } from '@nix/ui';
import { useEffect, useRef, useState, type ReactNode } from 'react';

import { useApiClient } from '../api/api-client-provider';
import {
  cancelArchive,
  requestArchive,
  saveArchive,
  type ArchiveScope,
  type ArchiveResult,
} from './export-archive';
import { ErrorPanel } from '@nix/web-foundation/components/states/status-panels';
import { PageSetupFields } from './page-setup-fields';
import {
  pageSetupError,
  pageSetupRequest,
  readExportChoices,
  rememberExportChoices,
  type PageSetup,
} from './page-setup';
import {
  formatFor,
  formatPreamble,
  preferredFormat,
  type ExportFormat,
  type FormatDescriptor,
} from './export-formats';

const SCOPES: readonly { value: ArchiveScope; label: string }[] = [
  { value: 'item', label: 'This item' },
  { value: 'subtree', label: 'With everything inside' },
];

type FormatState =
  | { readonly phase: 'loading' }
  | { readonly phase: 'empty' }
  | { readonly phase: 'failed'; readonly error: string }
  | { readonly phase: 'ready'; readonly formats: readonly FormatDescriptor[] };

type Progress =
  | { readonly phase: 'idle' }
  | { readonly phase: 'completed'; readonly result: ArchiveResult }
  | { readonly phase: 'queued' }
  | { readonly phase: 'running' }
  | { readonly phase: 'cancelling' }
  | { readonly phase: 'cancelled' }
  | { readonly phase: 'failed'; readonly error: string };

interface ActiveExport {
  readonly controller: AbortController;
  exportId: string | null;
  cancelling: boolean;
}

export interface ExportDialogProps {
  readonly open: boolean;
  readonly itemId: string;
  readonly workspaceId?: string | null;
  readonly itemType?: string | undefined;
  readonly hasChildren: boolean;
  readonly onClose: () => void;
}

function ExportChildren({
  itemId,
  workspaceId,
}: {
  readonly itemId: string;
  readonly workspaceId: string;
}): ReactNode {
  const client = useApiClient();
  const [preview, setPreview] = useState<{ titles: string[]; more: boolean } | null | 'failed'>(
    null,
  );
  useEffect(() => {
    const controller = new AbortController();
    void (async () => {
      const titles: string[] = [];
      try {
        let more = false;
        for await (const row of client.paginate(
          items.listItems(workspaceId, { parentId: itemId, pageSize: 50 }),
          { signal: controller.signal, forceRefresh: true },
        )) {
          if (titles.length === 200) {
            more = true;
            break;
          }
          titles.push(row.title || 'Untitled');
        }
        if (!controller.signal.aborted) setPreview({ titles, more });
      } catch {
        if (!controller.signal.aborted) setPreview('failed');
      }
    })();
    return () => {
      controller.abort();
    };
  }, [client, itemId, workspaceId]);
  if (preview === null)
    return (
      <Text role="status" variant="note">
        Checking child items…
      </Text>
    );
  if (preview === 'failed')
    return (
      <Text role="alert" variant="note">
        Could not preview the children. Choose This item to exclude them.
      </Text>
    );
  if (!preview.titles.length) return <Text variant="note">No visible child items right now.</Text>;
  return (
    <details>
      <summary className="cursor-pointer py-2">
        Preview direct children ({preview.titles.length}
        {preview.more ? '+' : ''})
      </summary>
      <ul className="max-h-40 list-disc overflow-y-auto pl-5 text-sm break-words">
        {preview.titles.map((title, index) => (
          <li key={index}>{title}</li>
        ))}
      </ul>
      {preview.more ? (
        <Text variant="note">Showing the first 200. Export limits may omit items.</Text>
      ) : null}
    </details>
  );
}

export function ExportDialog({
  open,
  itemId,
  hasChildren,
  workspaceId,
  itemType,
  onClose,
}: ExportDialogProps): ReactNode {
  const client = useApiClient();
  // The dialog opens the way the last export left it: someone who exports PDFs is not asked again.
  const [remembered] = useState(readExportChoices);
  const [formatState, setFormatState] = useState<FormatState>({ phase: 'loading' });
  const [format, setFormat] = useState<ExportFormat | null>(remembered.format);
  const [formatAttempt, setFormatAttempt] = useState(0);
  const [scope, setScope] = useState<ArchiveScope>(hasChildren ? 'subtree' : 'item');
  const [includeComments, setIncludeComments] = useState(remembered.includeComments);
  const [setup, setSetup] = useState<PageSetup>(remembered.setup);
  const [progress, setProgress] = useState<Progress>({ phase: 'idle' });
  const active = useRef<ActiveExport | null>(null);

  useEffect(() => {
    if (!open) return;
    const controller = new AbortController();
    void client
      .query(exportResources.formats(), {
        signal: controller.signal,
        forceRefresh: true,
      })
      .then((catalog) => {
        if (controller.signal.aborted) return;
        if (catalog.formats.length === 0) {
          setFormat(null);
          setFormatState({ phase: 'empty' });
          return;
        }
        setFormat((current) =>
          current !== null && formatFor(catalog.formats, current) !== undefined
            ? current
            : (preferredFormat(catalog.formats)?.format ?? null),
        );
        setFormatState({ phase: 'ready', formats: catalog.formats });
      })
      .catch((reason: unknown) => {
        if (controller.signal.aborted) return;
        setFormatState({
          phase: 'failed',
          error: isNixApiError(reason)
            ? (reason.detail ?? 'The export formats are unavailable.')
            : 'The export formats are unavailable. Check your connection and try again.',
        });
      });
    return () => {
      controller.abort();
    };
  }, [client, formatAttempt, open]);

  useEffect(() => {
    const activeRequest = active;
    return () => {
      const current = activeRequest.current;
      current?.controller.abort();
      if (current?.exportId !== null && current?.exportId !== undefined && !current.cancelling) {
        void cancelArchive(client, current.exportId).catch(() => undefined);
      }
      activeRequest.current = null;
    };
  }, [client]);

  const formats = formatState.phase === 'ready' ? formatState.formats : [];
  const selectedFormat = format === null ? undefined : formatFor(formats, format);
  const hasPageSetup = selectedFormat?.format === 'pdf' || selectedFormat?.format === 'docx';
  const setupError = hasPageSetup ? pageSetupError(setup) : null;
  const working =
    progress.phase === 'queued' || progress.phase === 'running' || progress.phase === 'cancelling';

  function updateProgress(state: Export, request: ActiveExport): void {
    if (active.current !== request || request.controller.signal.aborted) return;
    if (state.cancellationRequested) {
      setProgress({ phase: 'cancelling' });
    } else if (state.status === 'running') {
      setProgress({ phase: 'running' });
    } else if (state.status === 'queued') {
      setProgress({ phase: 'queued' });
    }
  }

  async function run(): Promise<void> {
    if (selectedFormat === undefined || working || setupError !== null) return;

    active.current?.controller.abort();
    const request: ActiveExport = {
      controller: new AbortController(),
      exportId: null,
      cancelling: false,
    };
    active.current = request;
    setProgress({ phase: 'queued' });
    rememberExportChoices({ format: selectedFormat.format, includeComments, setup });

    const outcome = await requestArchive({
      client,
      itemId,
      scope,
      format: selectedFormat.format,
      includeComments,
      pageSetup: pageSetupRequest(setup, selectedFormat.format),
      signal: request.controller.signal,
      onStarted: (state) => {
        request.exportId = state.id;
        updateProgress(state, request);
      },
      onProgress: (state) => {
        updateProgress(state, request);
      },
    });

    if (request.controller.signal.aborted || active.current !== request) return;
    active.current = null;

    if (!outcome.ok) {
      setProgress(
        outcome.cancelled ? { phase: 'cancelled' } : { phase: 'failed', error: outcome.error },
      );
      return;
    }

    saveArchive(outcome.value);
    if (
      outcome.value.loss.length > 0 ||
      outcome.value.omittedCount > 0 ||
      outcome.value.omissions.length > 0
    ) {
      setProgress({ phase: 'completed', result: outcome.value });
    } else {
      setProgress({ phase: 'idle' });
      onClose();
    }
  }

  async function cancelCurrent(closeAfter = false): Promise<void> {
    const request = active.current;
    if (request === null) {
      if (closeAfter) onClose();
      return;
    }
    if (request.cancelling) return;

    request.cancelling = true;
    request.controller.abort(new DOMException('cancelled', 'AbortError'));
    setProgress({ phase: 'cancelling' });
    if (request.exportId === null) {
      active.current = null;
      if (closeAfter) onClose();
      else setProgress({ phase: 'cancelled' });
      return;
    }

    try {
      await cancelArchive(client, request.exportId);
      if (active.current !== request) return;
      active.current = null;
      if (closeAfter) onClose();
      else setProgress({ phase: 'cancelled' });
    } catch (reason) {
      if (active.current !== request) return;
      active.current = null;
      setProgress({
        phase: 'failed',
        error: isNixApiError(reason)
          ? (reason.detail ?? 'The export could not be cancelled.')
          : 'The export could not be cancelled. It may still finish in the background.',
      });
    }
  }

  function requestClose(): void {
    if (working) {
      void cancelCurrent(true);
      return;
    }
    onClose();
  }

  function retryFormats(): void {
    setFormatState({ phase: 'loading' });
    setFormatAttempt((current) => current + 1);
  }

  const progressLabel =
    progress.phase === 'queued'
      ? 'Waiting to start…'
      : progress.phase === 'running'
        ? 'Preparing the download…'
        : progress.phase === 'cancelling'
          ? 'Cancelling the export…'
          : null;

  return (
    <Dialog
      open={open}
      title="Export"
      onClose={requestClose}
      closeLabel={working ? 'Cancel export' : 'Close'}
      actions={
        <>
          <Button
            variant="secondary"
            disabled={progress.phase === 'cancelling'}
            onClick={() => {
              if (working) void cancelCurrent();
              else onClose();
            }}
          >
            {working
              ? progress.phase === 'cancelling'
                ? 'Cancelling…'
                : 'Cancel export'
              : 'Close'}
          </Button>
          <Button
            onClick={() => {
              void run();
            }}
            disabled={working || selectedFormat === undefined || setupError !== null}
          >
            {working ? 'Exporting…' : 'Export'}
          </Button>
        </>
      }
    >
      <div className="flex min-w-0 flex-col gap-4 break-words">
        {formatState.phase === 'loading' ? (
          <div role="status" aria-busy="true">
            <Text tone="muted">Loading available export formats…</Text>
          </div>
        ) : null}

        {formatState.phase === 'empty' ? (
          <div role="status" className="flex flex-col items-start gap-2">
            <Text tone="muted">Export is not available right now. Try again in a moment.</Text>
            <Button variant="secondary" onClick={retryFormats}>
              Check again
            </Button>
          </div>
        ) : null}

        {formatState.phase === 'failed' ? (
          <div role="alert" className="flex flex-col items-start gap-2">
            <Text tone="muted">{formatState.error}</Text>
            <Button variant="secondary" onClick={retryFormats}>
              Try again
            </Button>
          </div>
        ) : null}

        {selectedFormat === undefined ? null : (
          <fieldset disabled={working} className="flex min-w-0 flex-col gap-4">
            <Field label="Format" hint={formatPreamble(selectedFormat)}>
              {(control) => (
                <Select
                  {...control}
                  value={selectedFormat.format}
                  disabled={working}
                  onChange={(event) => {
                    setFormat(event.target.value);
                    setProgress({ phase: 'idle' });
                  }}
                >
                  {formats.map((candidate) => (
                    <option key={candidate.format} value={candidate.format}>
                      {candidate.label} (.{candidate.extension})
                    </option>
                  ))}
                </Select>
              )}
            </Field>

            {selectedFormat.declaredLoss.length > 0 ? (
              <div className="flex flex-col gap-2" aria-label="Export limitations">
                {selectedFormat.declaredLoss.map((detail) => (
                  <Text key={detail} variant="note" tone="muted">
                    {detail}
                  </Text>
                ))}
              </div>
            ) : null}
            {hasChildren ? (
              <Segmented
                label="What to export"
                options={SCOPES}
                value={scope}
                onChange={(value) => {
                  setScope(value);
                  setProgress({ phase: 'idle' });
                }}
              />
            ) : null}
            {hasChildren ? (
              <div className="flex flex-col gap-1">
                <Text variant="note" aria-live="polite">
                  {scope === 'item'
                    ? 'Only this item. Saved views keep their settings. Child titles, properties and source rows are excluded.'
                    : 'Includes accessible children and their contents. Saved views can include child titles and properties even when their filters hide them.'}
                </Text>
                {scope === 'subtree' && workspaceId ? (
                  <ExportChildren key={itemId} itemId={itemId} workspaceId={workspaceId} />
                ) : null}
              </div>
            ) : null}
            {itemType === 'canvas' || (scope === 'subtree' && hasChildren) ? (
              <Text variant="note">
                {selectedFormat.format === 'nix'
                  ? 'Archive keeps editable canvas drawings. Import the .nix file in Nix to edit them.'
                  : 'Canvases export as a text list of shapes and connections. Choose Archive (.nix) to keep the editable drawing.'}
              </Text>
            ) : null}
            <Checkbox
              label="Include comments"
              checked={includeComments}
              disabled={working}
              onChange={(event) => {
                setIncludeComments(event.target.checked);
                setProgress({ phase: 'idle' });
              }}
            />
            {hasPageSetup ? (
              <PageSetupFields
                setup={setup}
                format={selectedFormat.format}
                error={setupError}
                onChange={(next) => {
                  setSetup(next);
                  setProgress({ phase: 'idle' });
                }}
              />
            ) : null}
          </fieldset>
        )}

        {progressLabel === null ? null : (
          <div role="status" aria-busy="true">
            <Text tone="muted">{progressLabel}</Text>
          </div>
        )}

        {progress.phase === 'cancelled' ? (
          <div role="status">
            <Text tone="muted">The export was cancelled. No download was started.</Text>
          </div>
        ) : null}

        {progress.phase === 'completed' ? (
          <div role="status" className="flex flex-col gap-2">
            <Text variant="note">{completedSummary(progress.result)}</Text>
            {[...progress.result.loss, ...progress.result.omissions].map((detail, index) => (
              <Text key={`${String(index)}:${detail}`} variant="note" tone="muted">
                {detail}
              </Text>
            ))}
          </div>
        ) : null}
        {progress.phase === 'failed' ? (
          <ErrorPanel title="The export ran into a problem" detail={progress.error} />
        ) : null}
      </div>
    </Dialog>
  );
}

function completedSummary(result: ArchiveResult): string {
  const count = (n: number): string => `${String(n)} ${n === 1 ? 'item' : 'items'}`;
  const started = `The download has started with ${count(result.itemCount)}.`;
  return result.omittedCount > 0
    ? `${started} ${count(result.omittedCount)} ${result.omittedCount === 1 ? 'was' : 'were'} left out.`
    : started;
}
