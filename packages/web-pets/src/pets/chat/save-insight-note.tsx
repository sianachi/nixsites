import { companionBodies, items } from '@nix/api-client';
import { createCompanionBodies } from '@nix/companion';
import { Button, Checkbox, Input, Select, Text, Textarea } from '@nix/ui';
import { useState, type ReactNode } from 'react';
import { Link } from 'react-router';
import { useApiClient } from '@nix/web-platform/api/api-client-provider';
import { useAccessibleWorkspaces } from '@nix/web-workspaces/workspaces/workspace-context';
import { ChatDestination } from './chat-destination';

export interface SavedInsight {
  readonly itemId: string;
  readonly workspaceId: string;
  readonly workspaceName: string;
  readonly title: string;
}

/** Opens in place under the reply, with the title and destination already filled in. */
export function SaveInsightNote({
  text,
  idempotencyKey,
  initialTitle = 'Conversation insight',
  initialWorkspaceId = '',
  onSaved,
  onClose,
}: {
  readonly idempotencyKey?: string;
  readonly text: string;
  readonly initialTitle?: string;
  readonly initialWorkspaceId?: string;
  /** Defaults to closing the form. */
  readonly onSaved?: (saved: SavedInsight) => void;
  readonly onClose: () => void;
}): ReactNode {
  const client = useApiClient();
  const { workspaces } = useAccessibleWorkspaces();
  const [workspaceId, setWorkspaceId] = useState(initialWorkspaceId);
  const [parentId, setParentId] = useState<string | null>(null);
  const [title, setTitle] = useState(initialTitle);
  const [body, setBody] = useState(text);
  const [confirmed, setConfirmed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [createdId, setCreatedId] = useState<string | null>(null);
  const overLimit = body.length > 16000;
  const destination = workspaces.find((entry) => entry.id === workspaceId);
  async function save() {
    setBusy(true);
    setError('');
    try {
      const created = await client.execute(
        items.createItem(workspaceId, {
          type: 'note',
          title,
          parentId,
          ...(idempotencyKey ? { idempotencyKey } : {}),
        }),
      );
      setCreatedId(created.id);
      try {
        if (idempotencyKey) {
          // Retrying a call save can return the original note after a lost response.
          // Reject a moved or populated note before sending the private call text.
          if (
            created.workspaceId !== workspaceId ||
            created.parentId !== parentId ||
            created.type !== 'note'
          )
            throw new Error('The destination has changed.');
          const before = await client.query(companionBodies.bodyUpdates(created.id, '0'), {
            forceRefresh: true,
          });
          if (before.headSeq !== '0' || before.updates.length > 0)
            throw new Error('The note already contains edits.');
        }
        await createCompanionBodies(client).append(created.id, body, new AbortController().signal);
        (onSaved ?? onClose)({
          itemId: created.id,
          workspaceId,
          workspaceName: destination?.name ?? '',
          title,
        });
      } catch {
        setError(
          'The note was created, but its text could not be confirmed. Open it before retrying to avoid duplicates.',
        );
      }
    } catch {
      setError('The insight could not be saved. Check your destination.');
    } finally {
      setBusy(false);
    }
  }
  return (
    <section
      aria-label="Save insight as note"
      className="flex flex-col gap-3 rounded-lg border border-divider bg-surface p-4"
    >
      <Text as="h2" variant="h4">
        Save insight as note
      </Text>
      <Input
        aria-label="Insight title"
        value={title}
        onChange={(event) => {
          setTitle(event.currentTarget.value);
        }}
      />
      <Textarea
        aria-label="Insight content"
        value={body}
        onChange={(event) => {
          setBody(event.currentTarget.value);
        }}
      />
      <Select
        aria-label="Insight destination workspace"
        value={workspaceId}
        onChange={(event) => {
          setWorkspaceId(event.currentTarget.value);
          setParentId(null);
          setConfirmed(false);
        }}
      >
        <option value="">Choose where to save</option>
        {workspaces
          .filter((entry) => entry.lifecycleState === 'active')
          .map((entry) => (
            <option key={entry.id} value={entry.id}>
              {entry.name}
            </option>
          ))}
      </Select>
      {workspaceId ? (
        <ChatDestination
          workspaceId={workspaceId}
          parentId={parentId}
          onChange={(id) => {
            setParentId(id);
            setConfirmed(false);
          }}
        />
      ) : null}
      {destination ? (
        <>
          <Text>
            {destination.kind === 'shared'
              ? 'This is a shared workspace.'
              : 'This is your personal workspace.'}{' '}
            Everyone who can read the destination note can read this insight, including content from
            other workspaces.
          </Text>
          <Checkbox
            label="I confirm this destination and its sharing"
            checked={confirmed}
            onChange={(event) => {
              setConfirmed(event.currentTarget.checked);
            }}
          />
        </>
      ) : null}
      {overLimit ? (
        <Text role="alert">Shorten the note to 16,000 characters before saving.</Text>
      ) : null}
      {error ? <Text role="alert">{error}</Text> : null}
      {createdId ? <Link to={`/w/${workspaceId}?item=${createdId}`}>Open created note</Link> : null}
      <div className="flex gap-2">
        <Button
          disabled={
            busy ||
            overLimit ||
            !!createdId ||
            !title.trim() ||
            !body.trim() ||
            !destination ||
            !confirmed
          }
          onClick={() => void save()}
        >
          Save to {destination?.name ?? 'a workspace'}
        </Button>
        <Button variant="secondary" disabled={busy} onClick={onClose}>
          Cancel
        </Button>
      </div>
    </section>
  );
}
