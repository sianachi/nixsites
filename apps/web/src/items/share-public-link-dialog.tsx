import {
  attachments as attachmentsApi,
  isCanceledError,
  isNixApiError,
  type PublicLink,
} from '@nix/api-client';
import { Button, Dialog, Field, Icon, Input, Select, Text } from '@nix/ui';
import { Check, Clock3, Copy, Globe, Link2, LockKeyhole } from 'lucide-react';
import { formatDateTime } from '@nix/web-foundation/lib/date-format';
import { useEffect, useState, type ReactNode } from 'react';

import { useApiClient } from '@nix/web-platform/api/api-client-provider';
import { LoadingPanel } from '@nix/web-foundation/components/states/status-panels';

type Phase = 'loading' | 'error' | 'none' | 'link' | 'confirmRevoke';

/**
 * A note's public link: what sharing means, then create; once it exists, the address, any linked
 * files the link withholds, and a revoke that confirms in place. Files keep their own control on
 * the Attachments page.
 */
export function SharePublicLinkDialog({
  itemId,
  title,
  onClose,
}: {
  readonly itemId: string;
  readonly title: string;
  readonly onClose: () => void;
}): ReactNode {
  const client = useApiClient();
  const [lifetime, setLifetime] = useState(0);
  const [attempt, setAttempt] = useState(0);
  const [phase, setPhase] = useState<Phase>('loading');
  const [link, setLink] = useState<PublicLink | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    const controller = new AbortController();
    client
      .query(attachmentsApi.getPublicLink(itemId), {
        signal: controller.signal,
        forceRefresh: true,
      })
      .then(
        (found) => {
          if (controller.signal.aborted) return;
          setLink(found);
          setPhase('link');
        },
        (reason: unknown) => {
          if (controller.signal.aborted || isCanceledError(reason)) return;
          // 404 is "no link yet"; anything else is a failure worth saying.
          if (!isNixApiError(reason) || reason.status !== 404) {
            setMessage('The public link could not be loaded.');
            setPhase('error');
            return;
          }
          setPhase('none');
        },
      );
    return () => {
      controller.abort();
    };
  }, [attempt, client, itemId]);

  async function create(): Promise<void> {
    setBusy(true);
    setMessage(null);
    try {
      setLink(
        await client.execute(
          attachmentsApi.createPublicLink(
            itemId,
            undefined,
            lifetime ? new Date(Date.now() + lifetime * 86400000).toISOString() : undefined,
          ),
        ),
      );
      setPhase('link');
    } catch (reason) {
      setMessage(
        isNixApiError(reason) && reason.detail
          ? reason.detail
          : 'The public link could not be created.',
      );
    } finally {
      setBusy(false);
    }
  }

  async function revoke(): Promise<void> {
    setBusy(true);
    setMessage(null);
    try {
      await client.execute(attachmentsApi.revokePublicLink(itemId));
      setLink(null);
      setCopied(false);
      setPhase('none');
    } catch (reason) {
      setMessage(
        isNixApiError(reason) && reason.detail
          ? reason.detail
          : 'The public link could not be revoked.',
      );
      setPhase('link');
    } finally {
      setBusy(false);
    }
  }

  async function copy(): Promise<void> {
    if (link === null) return;
    try {
      await navigator.clipboard.writeText(link.url);
      setCopied(true);
    } catch {
      setMessage('The link could not be copied. Select it and copy it by hand.');
    }
  }

  const actions =
    phase === 'none' ? (
      <>
        <Button variant="secondary" onClick={onClose}>
          Cancel
        </Button>
        <Button
          disabled={busy}
          onClick={() => {
            void create();
          }}
        >
          <Icon icon={Link2} size="sm" /> Create public link
        </Button>
      </>
    ) : phase === 'link' ? (
      <>
        <Button
          variant="danger"
          disabled={busy}
          onClick={() => {
            setPhase('confirmRevoke');
          }}
        >
          Revoke public link
        </Button>
        <Button variant="secondary" onClick={onClose}>
          Done
        </Button>
      </>
    ) : phase === 'confirmRevoke' ? (
      <>
        <Button
          variant="secondary"
          onClick={() => {
            setPhase('link');
          }}
        >
          Keep link
        </Button>
        <Button
          variant="danger"
          disabled={busy}
          onClick={() => {
            void revoke();
          }}
        >
          Revoke link
        </Button>
      </>
    ) : undefined;

  return (
    <Dialog open title={`Share “${title}”`} onClose={onClose} actions={actions}>
      <div className="flex flex-col gap-3">
        {phase === 'loading' ? <LoadingPanel label="public link" /> : null}
        {phase === 'error' ? (
          <Button
            variant="secondary"
            className="self-start"
            onClick={() => {
              setPhase('loading');
              setMessage(null);
              setAttempt((n) => n + 1);
            }}
          >
            Try again
          </Button>
        ) : null}
        {phase === 'none' || phase === 'link' ? (
          <div className="flex items-start gap-3">
            <span className="grid size-10 shrink-0 place-items-center rounded-full bg-accent/10 text-accent-text">
              <Icon icon={Globe} />
            </span>
            <div className="flex min-w-0 flex-col gap-1">
              <Text variant="h5" as="h3">
                {phase === 'link' ? 'Public link active' : 'Public read access'}
              </Text>
              <Text variant="bodySmall">
                Anyone with the link can read this note without signing in. It updates as you edit.
              </Text>
            </div>
          </div>
        ) : null}
        {phase === 'none' ? (
          <div className="flex items-start gap-2 rounded-md bg-surface p-3">
            <Icon icon={LockKeyhole} size="sm" className="mt-0.5 shrink-0 text-muted" />
            <Text variant="bodySmall" tone="muted">
              Comments, properties and child items stay private. Files show their latest version, or
              the latest approved one if reviews are on.
            </Text>
          </div>
        ) : null}
        {phase === 'none' ? (
          <Field label="Link expires">
            {(control) => (
              <Select
                {...control}
                value={lifetime}
                disabled={busy}
                onChange={(event) => {
                  setLifetime(Number(event.target.value));
                }}
              >
                <option value="0">When I revoke it</option>
                <option value="1">After 24 hours</option>
                <option value="7">After 7 days</option>
                <option value="30">After 30 days</option>
              </Select>
            )}
          </Field>
        ) : null}
        {phase === 'confirmRevoke' ? (
          <Text variant="bodySmall">
            Anyone holding the link loses access within a minute. You can create a new link later.
          </Text>
        ) : null}
        {phase === 'link' && link !== null ? (
          <>
            <div className="flex flex-wrap items-center gap-2">
              <Input
                readOnly
                aria-label="Public link"
                value={link.url}
                className="min-w-0 flex-1"
              />
              <Button
                variant="primary"
                onClick={() => {
                  void copy();
                }}
              >
                <Icon icon={copied ? Check : Copy} size="sm" />
                {copied ? 'Copied' : 'Copy link'}
              </Button>
            </div>
            <div className="flex items-start gap-2 text-muted">
              <Icon icon={Clock3} size="sm" className="shrink-0" />
              {link.expiresAt ? (
                <Text variant="note" tone="muted">
                  Expires {formatDateTime(new Date(link.expiresAt))}. In-progress file links can
                  remain available for up to a minute.
                </Text>
              ) : (
                <Text variant="note" tone="muted">
                  Available until you revoke the link.
                </Text>
              )}
            </div>
            {link.withheldFiles.length === 0 ? null : (
              <div className="flex flex-col gap-1">
                <Text variant="note" as="h3">
                  Not shown, no approved version
                </Text>
                <ul aria-label="Files not shown" className="flex flex-col gap-1">
                  {link.withheldFiles.map((file) => (
                    <li key={file.fileItemId}>
                      <Text variant="note" as="span">
                        {file.name}
                      </Text>
                    </li>
                  ))}
                </ul>
              </div>
            )}
          </>
        ) : null}
        {message === null ? null : (
          <Text variant="note" as="p" role="alert">
            {message}
          </Text>
        )}
      </div>
    </Dialog>
  );
}
