import { Button, ChoiceButton, Dialog, Icon, Tag, Text, focusRing } from '@nix/ui';
import { FileArchive, FileCheck2, FileUp, ShieldCheck } from 'lucide-react';
import { useEffect, useRef, useState, type ChangeEvent, type ReactNode } from 'react';
import { useNavigate } from 'react-router';

import { isCanceledError, isNixApiError, NixErrorKind } from '@nix/api-client';

import { useApiClient } from '@nix/web-platform/api/api-client-provider';
import { useRouteDialog } from '@nix/web-foundation/layout/route-dialog-context';
import { useTemplateLibrary } from '../template-library-context';
import {
  beginAndPreviewTemplate,
  cancelTemplateImport,
  commitAndWaitTemplate,
  type TemplateImportPreview,
} from '../template-api';
import {
  forgetDraft,
  identify,
  isSameFile,
  readDraft,
  writeDraft,
  type FileIdentity,
} from './import-draft';
import { templateFailure } from '../use-templates';
import { useWorkspace } from '@nix/web-workspaces/workspaces/workspace-context';

export function TemplateImportPage(): ReactNode {
  const dialog = useRouteDialog();
  const client = useApiClient();
  const navigate = useNavigate();
  const { workspaceId } = useWorkspace();
  const templateLibrary = useTemplateLibrary();
  const templateCapabilities = templateLibrary.capabilities;
  const templateStatus = templateLibrary.status;
  const [recovered] = useState(() => readDraft(workspaceId));
  const [file, setFile] = useState<File | null>(null);
  const [importId, setImportId] = useState<string | null>(recovered.importId);
  const [preview, setPreview] = useState<TemplateImportPreview | null>(recovered.preview);
  const [idempotencyKey, setIdempotencyKey] = useState(recovered.idempotencyKey);
  const [previewFileIdentity, setPreviewFileIdentity] = useState<FileIdentity | null>(
    recovered.fileIdentity,
  );
  const [commitRequiresDiscard, setCommitRequiresDiscard] = useState(false);
  const [activity, setActivity] = useState<
    'idle' | 'validating' | 'importing' | 'replacing' | 'discarding'
  >('idle');
  const [error, setError] = useState<string | null>(null);
  const [discarding, setDiscarding] = useState(false);
  const activeRequest = useRef<AbortController | null>(null);
  const activeImportId = useRef<string | null>(recovered.importId);
  const filePicker = useRef<HTMLInputElement>(null);
  const previewHeading = useRef<HTMLDivElement | null>(null);
  const working = activity !== 'idle';
  const staged =
    file !== null || preview !== null || importId !== null || previewFileIdentity !== null;

  function backToTemplates(): void {
    void navigate(`/w/${workspaceId}/templates`, { replace: true });
  }
  const close = dialog?.close ?? backToTemplates;

  useEffect(
    () => () => {
      activeRequest.current?.abort();
    },
    [],
  );

  useEffect(() => {
    if (!staged) return;
    function warn(event: BeforeUnloadEvent): void {
      event.preventDefault();
    }
    globalThis.addEventListener('beforeunload', warn);
    return () => {
      globalThis.removeEventListener('beforeunload', warn);
    };
  }, [staged]);

  useEffect(() => {
    if (preview !== null) previewHeading.current?.focus();
  }, [preview]);

  function choose(event: ChangeEvent<HTMLInputElement>): void {
    const selected = event.target.files?.[0] ?? null;
    const keepsRecoveredAttempt =
      selected !== null &&
      previewFileIdentity !== null &&
      isSameFile(selected, previewFileIdentity);
    if (keepsRecoveredAttempt) {
      setFile(selected);
      setError(null);
      writeDraft(workspaceId, {
        importId,
        preview,
        idempotencyKey,
        fileIdentity: identify(selected),
      });
      return;
    }
    void replaceSelection(selected, event.currentTarget);
  }

  async function replaceSelection(selected: File | null, input: HTMLInputElement): Promise<void> {
    const request = activeRequest.current;
    request?.abort();
    if (activeRequest.current === request) activeRequest.current = null;
    const previousImportId = activeImportId.current;
    setError(null);
    if (previousImportId !== null) {
      setActivity('replacing');
      try {
        await cancelTemplateImport(client, previousImportId);
      } catch (reason) {
        // Let the same replacement be chosen again. React still owns the previous archive state.
        input.value = '';
        setError(
          `${templateFailure(reason, 'The previous template import could not be released.')} It remains available to retry or discard.`,
        );
        setActivity('idle');
        return;
      }
      setActivity('idle');
    }

    setFile(selected);
    setPreview(null);
    setCommitRequiresDiscard(false);
    setPreviewFileIdentity(null);
    const nextIdempotencyKey = globalThis.crypto.randomUUID();
    setIdempotencyKey(nextIdempotencyKey);
    setImportId(null);
    activeImportId.current = null;
    if (selected === null) {
      forgetDraft(workspaceId);
      return;
    }
    const fileIdentity = identify(selected);
    setPreviewFileIdentity(fileIdentity);
    writeDraft(workspaceId, {
      importId: null,
      preview: null,
      idempotencyKey: nextIdempotencyKey,
      fileIdentity,
    });
  }

  async function validate(): Promise<void> {
    if (file === null) {
      setError('Choose a .nix template file first.');
      return;
    }
    setActivity('validating');
    setError(null);
    activeRequest.current?.abort();
    const controller = new AbortController();
    activeRequest.current = controller;
    const fileIdentity = identify(file);
    setPreviewFileIdentity(fileIdentity);
    writeDraft(workspaceId, {
      importId,
      preview,
      idempotencyKey,
      fileIdentity,
    });
    try {
      const result = await beginAndPreviewTemplate(
        client,
        {
          workspaceId,
          fileName: file.name,
          mediaType: file.type || 'application/octet-stream',
          byteLength: file.size,
          idempotencyKey,
        },
        file,
        controller.signal,
        (startedImportId) => {
          activeImportId.current = startedImportId;
          setImportId(startedImportId);
          setPreviewFileIdentity(fileIdentity);
          writeDraft(workspaceId, {
            importId: startedImportId,
            preview: null,
            idempotencyKey,
            fileIdentity,
          });
        },
      );
      if (controller.signal.aborted || activeRequest.current !== controller) return;
      if (result.preview === null) {
        throw new Error('The template preview did not become ready.');
      }
      activeImportId.current = result.id;
      setImportId(result.id);
      setPreview(result.preview);
      setCommitRequiresDiscard(false);
      setPreviewFileIdentity(fileIdentity);
      writeDraft(workspaceId, {
        importId: result.id,
        preview: result.preview,
        idempotencyKey,
        fileIdentity,
      });
    } catch (reason) {
      if (controller.signal.aborted || isCanceledError(reason)) return;
      const recovery =
        activeImportId.current === null
          ? 'The selected archive and retry identity remain in this tab, so you can safely try validation again.'
          : 'The same durable attempt is retained, so you can safely try validation again.';
      setError(
        `${templateFailure(reason, 'This template file could not be validated.')} ${recovery}`,
      );
    } finally {
      if (activeRequest.current === controller) {
        activeRequest.current = null;
        setActivity('idle');
      }
    }
  }

  async function finish(): Promise<void> {
    if (preview === null || importId === null || commitRequiresDiscard) return;
    setActivity('importing');
    setError(null);
    activeRequest.current?.abort();
    const controller = new AbortController();
    activeRequest.current = controller;
    try {
      await commitAndWaitTemplate(client, importId, preview.digest, controller.signal);
      if (controller.signal.aborted || activeRequest.current !== controller) return;
      activeImportId.current = null;
      setImportId(null);
      forgetDraft(workspaceId);
      backToTemplates();
    } catch (reason) {
      if (controller.signal.aborted || isCanceledError(reason)) return;
      if (
        isNixApiError(reason) &&
        (reason.code === 'template.file_changed' ||
          (reason.kind === NixErrorKind.Operation && reason.code.startsWith('template')))
      ) {
        setCommitRequiresDiscard(true);
        setError(
          `${reason.detail ?? 'The template import cannot continue.'} Discard this attempt before previewing the file again.`,
        );
        return;
      }
      setError(
        `${templateFailure(reason, 'This template could not be added to the library.')} This durable attempt is retained and can be retried safely.`,
      );
    } finally {
      if (activeRequest.current === controller) {
        activeRequest.current = null;
        setActivity('idle');
      }
    }
  }

  async function discard(): Promise<void> {
    const request = activeRequest.current;
    request?.abort();
    if (activeRequest.current === request) activeRequest.current = null;
    setActivity('discarding');
    setError(null);
    const currentImportId = activeImportId.current;
    try {
      if (currentImportId !== null) await cancelTemplateImport(client, currentImportId);
      activeImportId.current = null;
      setImportId(null);
      forgetDraft(workspaceId);
      backToTemplates();
    } catch (reason) {
      setDiscarding(false);
      setError(templateFailure(reason, 'This staged template import could not be discarded.'));
      setActivity('idle');
    }
  }

  if (templateStatus === 'loading') {
    return (
      <Dialog open title="Opening template import" titleIcon={FileUp} onClose={close}>
        <Text tone="muted" role="status">
          Checking template access…
        </Text>
      </Dialog>
    );
  }

  if (templateStatus === 'error' || !templateCapabilities.canManage) {
    const failed = templateStatus === 'error';
    return (
      <Dialog
        open
        title={failed ? 'Template library unavailable' : 'Template import unavailable'}
        titleIcon={ShieldCheck}
        onClose={close}
        actions={
          <>
            <Button variant="secondary" onClick={backToTemplates}>
              Back to templates
            </Button>
            {failed ? <Button onClick={templateLibrary.reload}>Try again</Button> : null}
          </>
        }
      >
        <Text tone="muted">
          {failed
            ? (templateLibrary.error ??
              'The template library could not be loaded. Check the connection.')
            : 'You can browse and download workspace templates, but you cannot add or change them.'}
        </Text>
      </Dialog>
    );
  }

  const canAdd = !working && importId !== null && preview !== null && !commitRequiresDiscard;

  return (
    <Dialog
      open
      presentation="studio"
      className="h-fit sm:h-fit sm:max-w-3xl"
      title="Import template"
      titleIcon={FileUp}
      subtitle="Workspace template library"
      closeLabel="Cancel template import"
      closeDisabled={discarding || activity === 'importing' || activity === 'replacing'}
      onClose={() => {
        if (staged) setDiscarding(true);
        else close();
      }}
    >
      <section
        aria-label="Template import"
        className="grid min-h-0 min-w-0 gap-4 overflow-y-auto overscroll-contain p-3 @2xl/studio:grid-cols-2 @2xl/studio:p-5"
      >
        <div className="flex min-w-0 flex-col items-start gap-3 [overflow-wrap:anywhere]">
          <input
            ref={filePicker}
            type="file"
            aria-label="Template file"
            accept=".nix,application/x-nix-template,application/zip"
            className="sr-only"
            tabIndex={-1}
            aria-hidden="true"
            onChange={choose}
            disabled={working}
          />
          <ChoiceButton
            label={file !== null || preview !== null ? 'Change file' : 'Choose file'}
            detail={file === null ? 'Nix template archive (.nix)' : `Selected: ${file.name}`}
            illustration={<Icon icon={FileArchive} size="lg" />}
            className="w-full"
            disabled={working}
            onClick={() => {
              filePicker.current?.click();
            }}
          />
          {file === null && preview === null && previewFileIdentity !== null ? (
            <Text variant="bodySmall" role="status">
              A previous attempt for {previewFileIdentity.name} can be resumed. Select that same
              file again. Nix kept the retry details, but this browser did not retain the archive
              bytes.
            </Text>
          ) : null}
          {file === null &&
          preview === null &&
          importId !== null &&
          previewFileIdentity === null ? (
            <Text variant="bodySmall" role="status">
              A durable attempt is still recorded, but its local file details are unavailable.
              Discard it before choosing the archive again.
            </Text>
          ) : null}
          {activity === 'replacing' ? (
            <Text as="p" variant="caption" role="status" tone="muted">
              Releasing the previous staged import…
            </Text>
          ) : null}
          {error === null ? null : (
            <div className="flex flex-col items-start gap-2">
              <Text variant="bodySmall" role="alert">
                {error}
              </Text>
              {commitRequiresDiscard ? (
                <Button
                  variant="secondary"
                  onClick={() => {
                    setDiscarding(true);
                  }}
                >
                  Discard attempt
                </Button>
              ) : null}
            </div>
          )}
        </div>

        <section
          aria-label="Import preview"
          className="flex min-w-0 flex-col gap-3 rounded-lg border border-divider bg-surface bg-linear-to-br from-accent/5 to-transparent p-4 [overflow-wrap:anywhere]"
        >
          {preview === null ? (
            <>
              <Text variant="h4" as="h3">
                Preview
              </Text>
              <Text variant="bodySmall" tone="muted">
                Validate the file to see what it contains before adding it to the library.
              </Text>
            </>
          ) : (
            <>
              <div ref={previewHeading} tabIndex={-1} className={focusRing}>
                <Icon icon={FileCheck2} size="md" />
                <Text variant="h3">{preview.profile.name}</Text>
                {preview.profile.description.length === 0 ? null : (
                  <Text variant="bodySmall" tone="muted">
                    {preview.profile.description}
                  </Text>
                )}
                <Text as="p" variant="caption" role="status" aria-live="polite" tone="muted">
                  Validation complete. Review this preview before adding it to the library.
                </Text>
              </div>
              <div className="grid grid-cols-3 gap-3">
                <ImportCount label="Items" value={preview.itemCount} />
                <ImportCount label="Bodies" value={preview.bodyCount} />
                <ImportCount label="Views" value={preview.viewCount} />
              </div>
              <div className="flex flex-wrap gap-1.5">
                {preview.profile.includeBody ? <Tag tone="muted">Content</Tag> : null}
                {preview.profile.includeChildren ? <Tag tone="muted">Children</Tag> : null}
                <Tag>{preview.rootItemType}</Tag>
              </div>
              {file === null ? (
                <Text variant="bodySmall" role="status">
                  This recovered preview is ready because Nix retained the uploaded archive for this
                  durable attempt. This browser stored recovery details, not local file bytes.
                </Text>
              ) : null}
            </>
          )}
        </section>
      </section>

      <footer className="flex shrink-0 flex-wrap justify-end gap-2 border-t border-divider bg-surface-raised px-3 py-2">
        <Button
          variant={file !== null && preview === null ? 'primary' : 'secondary'}
          disabled={working || file === null || preview !== null}
          onClick={() => void validate()}
        >
          <Icon icon={ShieldCheck} size="sm" />{' '}
          {activity === 'validating' ? 'Validating…' : 'Validate file'}
        </Button>
        <Button
          variant={preview === null ? 'secondary' : 'primary'}
          disabled={!canAdd}
          onClick={() => void finish()}
        >
          {activity === 'importing' ? 'Importing…' : 'Add to library'}
        </Button>
      </footer>

      <Dialog
        open={discarding}
        title="Discard this import?"
        closeDisabled={activity === 'discarding'}
        onClose={() => {
          if (activity !== 'discarding') setDiscarding(false);
        }}
        actions={
          <>
            <Button
              variant="secondary"
              disabled={activity === 'discarding'}
              onClick={() => {
                setDiscarding(false);
              }}
            >
              Keep reviewing
            </Button>
            <Button disabled={activity === 'discarding'} onClick={() => void discard()}>
              {activity === 'discarding' ? 'Discarding…' : 'Discard import'}
            </Button>
          </>
        }
      >
        <Text variant="bodySmall">
          The staged import and the local recovery details will be removed.
        </Text>
      </Dialog>
    </Dialog>
  );
}

function ImportCount({
  label,
  value,
}: {
  readonly label: string;
  readonly value: number;
}): ReactNode {
  return (
    <div className="rounded-md bg-surface p-2 text-center">
      <Text variant="h3">{String(value)}</Text>
      <Text variant="caption" tone="muted">
        {label}
      </Text>
    </div>
  );
}
