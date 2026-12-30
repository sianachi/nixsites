import { isNixApiError, skills, type SkillDetail, type SkillSummary } from '@nix/api-client';
import { Button, Text } from '@nix/ui';
import { useCallback, useEffect, useRef, useState, type ReactElement } from 'react';

import { useLoadOnMount } from '@nix/web-foundation/lib/use-load-on-mount';
import { useApiClient } from '@nix/web-platform/api/api-client-provider';
import { useWorkspace } from '@nix/web-workspaces/workspaces/workspace-context';
import { SettingsSection } from '../shared/settings-section';
import { readSkill } from './skill-files';

function reason(cause: unknown, fallback: string): string {
  if (isNixApiError(cause)) return cause.detail ?? fallback;
  return cause instanceof Error ? cause.message : fallback;
}

/**
 * A library of skills for pets: small folders of instructions. The workspace library is shared with
 * the workspace; the personal one follows the person across workspaces. Nothing in a skill runs, and
 * a pet cannot add one: a person does, here.
 */
export function SkillLibrary({
  scope,
}: {
  readonly scope: 'workspace' | 'personal';
}): ReactElement {
  const client = useApiClient();
  const { workspaceId } = useWorkspace();
  const library = scope === 'workspace' ? workspaceId : undefined;
  const [rows, setRows] = useState<readonly SkillSummary[] | null>(null);
  const [open, setOpen] = useState<SkillDetail | null>(null);
  const [removing, setRemoving] = useState<string | null>(null);
  const [notice, setNotice] = useState('');
  const [problem, setProblem] = useState('');
  const [busy, setBusy] = useState(false);
  const files = useRef<HTMLInputElement>(null);
  const folder = useRef<HTMLInputElement>(null);
  const addButton = useRef<HTMLButtonElement>(null);
  const focusAdd = useRef(false);

  // A deleted row takes the focused button with it; land on a control that still exists.
  useEffect(() => {
    if (busy || !focusAdd.current) return;
    focusAdd.current = false;
    addButton.current?.focus();
  }, [busy]);

  const load = useCallback(async (): Promise<void> => {
    try {
      setRows(await client.query(skills.list(library), { forceRefresh: true }));
    } catch {
      setProblem('The skills could not be loaded.');
    }
  }, [client, library]);
  useLoadOnMount(load);

  async function run(action: () => Promise<string>, failure: string, working = ''): Promise<void> {
    setBusy(true);
    setNotice(working);
    setProblem('');
    try {
      const done = await action();
      await load();
      setNotice(done);
    } catch (cause) {
      setNotice('');
      setProblem(reason(cause, failure));
    } finally {
      setBusy(false);
    }
  }

  const add = (picked: FileList | null): Promise<void> =>
    run(
      async () => {
        const made = await client.execute(
          skills.create(await readSkill([...(picked ?? [])]), library),
        );
        return `Added “${made.name}”.`;
      },
      'The skill could not be added.',
      'Adding…',
    );

  const view = (row: SkillSummary): Promise<void> => {
    if (open?.id === row.id) {
      setOpen(null);
      return Promise.resolve();
    }
    return run(async () => {
      setOpen(await client.query(skills.get(row.id, library)));
      return '';
    }, 'The skill could not be opened.');
  };

  const remove = (row: SkillSummary): Promise<void> =>
    run(async () => {
      await client.execute(skills.remove(row.id, library));
      setRemoving(null);
      if (open?.id === row.id) setOpen(null);
      focusAdd.current = true;
      return `Deleted “${row.name}”.`;
    }, 'The skill could not be deleted.');

  const copy = (row: SkillSummary): Promise<void> =>
    run(async () => {
      await client.execute(skills.copyToWorkspace(workspaceId, row.id));
      return `Copied “${row.name}” to this workspace. The copy is separate from yours.`;
    }, 'The skill could not be copied. Only someone who manages the workspace can add skills.');

  const onPicked = (event: React.ChangeEvent<HTMLInputElement>): void => {
    const input = event.currentTarget;
    void add(input.files).then(() => {
      input.value = '';
    });
  };

  return (
    <SettingsSection
      title="Skills"
      summary={
        scope === 'workspace'
          ? 'Instructions any companion in this workspace can use, once a chat turns them on.'
          : 'Instructions only your companions can use, in every workspace.'
      }
    >
      {rows === null ? (
        problem === '' ? (
          <Text role="status">Loading skills…</Text>
        ) : (
          <div>
            <Button
              variant="secondary"
              onClick={() => {
                setProblem('');
                void load();
              }}
            >
              Try again
            </Button>
          </div>
        )
      ) : rows.length === 0 ? (
        <Text variant="note">No skills yet.</Text>
      ) : (
        <ul className="m-0 flex list-none flex-col gap-3 p-0">
          {rows.map((row) => (
            <li key={row.id} className="flex min-w-0 flex-col gap-1">
              <Text as="span" variant="bodySmall" className="font-medium">
                {row.name}
              </Text>
              <Text as="span" variant="note" tone="muted">
                {row.description}
                {row.fileCount > 0
                  ? ` · ${String(row.fileCount)} ${row.fileCount === 1 ? 'file' : 'files'}`
                  : ''}
              </Text>
              <div className="flex flex-wrap gap-2">
                <Button
                  variant="ghost"
                  aria-label={`${open?.id === row.id ? 'Hide' : 'View'} ${row.name}`}
                  aria-expanded={open?.id === row.id}
                  disabled={busy}
                  onClick={() => void view(row)}
                >
                  {open?.id === row.id ? 'Hide' : 'View'}
                </Button>
                {scope === 'personal' ? (
                  <Button
                    variant="ghost"
                    aria-label={`Copy to this workspace: ${row.name}`}
                    disabled={busy}
                    onClick={() => void copy(row)}
                  >
                    Copy to this workspace
                  </Button>
                ) : null}
                {/* One button opens and cancels the question, so focus stays on the safe answer. */}
                <Button
                  variant="ghost"
                  aria-label={`${removing === row.id ? 'Keep' : 'Delete'} ${row.name}`}
                  aria-expanded={removing === row.id}
                  disabled={busy}
                  onClick={() => {
                    setRemoving(removing === row.id ? null : row.id);
                  }}
                >
                  {removing === row.id ? 'Keep' : 'Delete'}
                </Button>
                {removing === row.id ? (
                  <Button
                    variant="danger"
                    aria-label={`Delete for good: ${row.name}`}
                    disabled={busy}
                    onClick={() => void remove(row)}
                  >
                    Delete for good
                  </Button>
                ) : null}
              </div>
              {removing === row.id ? (
                <Text variant="note" role="status">
                  This cannot be undone. Chats that use it will stop.
                </Text>
              ) : null}
              {open?.id === row.id ? <SkillText skill={open} /> : null}
            </li>
          ))}
        </ul>
      )}
      {problem === '' ? null : <Text role="alert">{problem}</Text>}
      {notice === '' ? null : <Text role="status">{notice}</Text>}
      <div className="flex flex-wrap gap-2">
        <Button
          ref={addButton}
          variant="secondary"
          disabled={busy}
          onClick={() => {
            files.current?.click();
          }}
        >
          Add files
        </Button>
        <Button
          variant="secondary"
          disabled={busy}
          onClick={() => {
            folder.current?.click();
          }}
        >
          Add a folder
        </Button>
      </div>
      <Text variant="note" tone="muted">
        A skill is a SKILL.md file (a name, a description, then the instructions), alone or in a
        folder with other text files. Nothing in it runs or gives a companion more access.
      </Text>
      <input
        ref={files}
        type="file"
        multiple
        hidden
        aria-label="Skill files"
        data-testid="skill-files"
        onChange={onPicked}
      />
      <input
        ref={folder}
        type="file"
        hidden
        aria-label="Skill folder"
        data-testid="skill-folder"
        {...{ webkitdirectory: '' }}
        onChange={onPicked}
      />
    </SettingsSection>
  );
}

/** A skill's instructions and reference files as plain text. */
function SkillText({ skill }: { readonly skill: SkillDetail }): ReactElement {
  return (
    <div className="flex min-w-0 flex-col gap-2 rounded border border-divider p-3">
      <pre className="m-0 max-h-60 overflow-auto whitespace-pre-wrap text-sm">
        {skill.instructions}
      </pre>
      {skill.files.map((file) => (
        <details key={file.path}>
          <summary>{file.path}</summary>
          <pre className="m-0 max-h-60 overflow-auto whitespace-pre-wrap text-sm">{file.text}</pre>
        </details>
      ))}
    </div>
  );
}
