import { attachments as attachmentsApi, isNixApiError, items } from '@nix/api-client';
import { Button, Checkbox, Dialog, Text, useUndo } from '@nix/ui';
import { useId, useState, type ReactNode } from 'react';

import { readComments } from '@nix/web-editor/editor/comment-anchors';
import type { ItemProperties } from '@nix/web-collections/properties/use-item-properties';
import { useApiClient } from '@nix/web-platform/api/api-client-provider';
import { useBackDismiss } from '@nix/web-foundation/layout/use-back-dismiss';
import { useOptionalWorkspace } from '@nix/web-workspaces/workspaces/workspace-context';

interface Entry {
  readonly key: 'comments' | 'suggesting' | 'reviewStates' | 'fullWidth' | 'withholdFromPets';
  readonly label: string;
  readonly on: string;
  readonly off: string;
}

const NOTE_ENTRIES: readonly Entry[] = [
  {
    key: 'comments',
    label: 'Comments',
    on: 'People can discuss this note. Turning comments off hides existing threads without deleting them.',
    off: 'Turn on discussions and bring back any hidden threads.',
  },
  {
    key: 'suggesting',
    label: 'Suggesting',
    on: 'Editors can switch to suggesting mode and propose changes for review.',
    off: 'Existing suggestions stay in the text. Turn this on to allow new suggestions.',
  },
  {
    key: 'fullWidth',
    label: 'Full width',
    on: 'The note fills its pane.',
    off: 'The note uses a narrower reading width on large screens.',
  },
];

const FILE_ENTRY: Entry = {
  key: 'reviewStates',
  label: 'Review states',
  on: 'Versions move through draft, in review and approved. Turning this off shares the newest version.',
  off: 'The newest version is shared. Turn this on to review versions before sharing them.',
};

const PET_ENTRY: Entry = {
  key: 'withholdFromPets',
  label: 'Withhold from companions',
  on: 'Companions cannot use this item or its contents in a job or a handoff.',
  off: 'Turn this on to exclude this item and its contents from companion jobs and handoffs.',
};

export function ItemSettingsPane({ details }: { readonly details: ItemProperties }): ReactNode {
  const client = useApiClient();
  const workspace = useOptionalWorkspace();
  const { item } = details;
  const undo = useUndo();
  const id = useId();
  const [problem, setProblem] = useState<string | null>(null);
  const [confirmReviewOff, setConfirmReviewOff] = useState(false);
  const [saving, setSaving] = useState(false);
  useBackDismiss(confirmReviewOff, () => {
    setConfirmReviewOff(false);
  });

  if (item === null) {
    return details.error === null ? (
      <Text variant="note" tone="muted">
        Loading this item&rsquo;s settings…
      </Text>
    ) : null;
  }

  const entries = [
    ...(item.type === 'file' ? [FILE_ENTRY] : item.type === 'note' ? NOTE_ENTRIES : []),
    ...(workspace?.workspaceId === item.workspaceId && workspace.workspace.canRename
      ? [PET_ENTRY]
      : []),
  ];
  if (entries.length === 0) return null;

  async function hasPublicLink(itemId: string): Promise<boolean> {
    try {
      await client.query(attachmentsApi.getPublicLink(itemId), { forceRefresh: true });
      return true;
    } catch (error) {
      if (isNixApiError(error) && error.status === 404) return false;
      throw error;
    }
  }

  async function toggle({ key, label }: Entry, next: boolean, confirmed = false): Promise<void> {
    if (item === null || saving) return;
    setProblem(null);
    setSaving(true);
    try {
      if (key === 'reviewStates' && !next && !confirmed && (await hasPublicLink(item.id))) {
        setConfirmReviewOff(true);
        return;
      }
      if (key === 'withholdFromPets') {
        await client.execute(items.setItemPetProtection(item.id, item.workspaceId, next));
      } else {
        const refused = await details.setSettings({ [key]: next });
        if (refused !== null) {
          setProblem(refused);
          return;
        }
        if (key === 'comments') readComments(item.id).refresh();
      }
      undo.push(`Turned ${next ? 'on' : 'off'} ${label} for “${item.title}”`, async () => {
        try {
          // The undo can run after navigation. Recheck the item and avoid reverting another edit.
          const latest = await client.query(items.itemById(item.id), { forceRefresh: true });
          if (latest.settings[key] !== next) {
            undo.notify('This setting has changed since you saved it.');
            return;
          }
          if (key === 'reviewStates' && next && (await hasPublicLink(item.id))) {
            undo.notify(
              'This file has a public link. Turn off review states in Item settings to review sharing first.',
            );
            return;
          }
          if (key === 'withholdFromPets') {
            await client.execute(items.setItemPetProtection(item.id, item.workspaceId, !next));
          } else {
            await client.execute(
              items.setItemSettings(item.workspaceId, item.id, { [key]: !next }),
            );
            if (key === 'comments') readComments(item.id).refresh();
          }
        } catch {
          undo.notify('Could not undo this setting. Check the item and try again.');
        }
      });
    } catch (error) {
      setProblem(isNixApiError(error) ? error.message : 'Could not save this setting. Try again.');
    } finally {
      setSaving(false);
    }
  }

  return (
    <section
      className="flex min-w-0 flex-col gap-3 border-t border-divider pt-4 @2xl/settings:border-t-0 @2xl/settings:border-l @2xl/settings:pt-0 @2xl/settings:pl-6"
      aria-label="Item behaviour"
    >
      <Text variant="h4" as="h3">
        Behaviour and access
      </Text>
      {entries.map((entry) => {
        const checked = item.settings?.[entry.key] ?? false;
        const inherited =
          entry.key === 'withholdFromPets' && !checked && item.withheldFromPets === true;
        const helpId = `${id}-${entry.key}`;
        return (
          <div key={entry.key} className="flex flex-col gap-0.5">
            <Checkbox
              label={entry.label}
              checked={checked}
              aria-describedby={helpId}
              disabled={saving}
              onChange={(event) => {
                void toggle(entry, event.target.checked);
              }}
            />
            <Text
              id={helpId}
              variant="bodySmall"
              tone="muted"
              className="ps-(--control-sm) any-pointer-coarse:ps-(--control-lg)"
            >
              {inherited
                ? 'A parent already keeps this item out of companion jobs. Turn this on to protect it independently.'
                : checked
                  ? entry.on
                  : entry.off}
            </Text>
          </div>
        );
      })}
      {saving ? (
        <Text role="status" variant="note">
          Saving…
        </Text>
      ) : null}
      {problem === null ? null : (
        <Text variant="note" role="alert" className="text-danger">
          {problem}
        </Text>
      )}
      {confirmReviewOff ? (
        <Dialog
          open
          title="Turn off review states?"
          onClose={() => {
            setConfirmReviewOff(false);
          }}
          actions={
            <>
              <Button
                variant="secondary"
                onClick={() => {
                  setConfirmReviewOff(false);
                }}
              >
                Keep review states
              </Button>
              <Button
                variant="danger"
                onClick={() => {
                  setConfirmReviewOff(false);
                  void toggle(FILE_ENTRY, false, true);
                }}
              >
                Turn off
              </Button>
            </>
          }
        >
          <Text variant="bodySmall">
            This file has a public link. Without review states, the newest version of the file is
            shared, even if nobody has reviewed it yet.
          </Text>
        </Dialog>
      ) : null}
    </section>
  );
}
