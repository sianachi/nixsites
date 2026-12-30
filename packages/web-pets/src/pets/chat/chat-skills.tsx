import { isNixApiError, skills, type SkillSummary } from '@nix/api-client';
import { Button, Checkbox, Icon, Popover, Text } from '@nix/ui';
import { ChevronDown, ChevronUp, WandSparkles } from 'lucide-react';
import { useEffect, useId, useState, type ReactNode } from 'react';

import { useApiClient } from '@nix/web-platform/api/api-client-provider';

/** The workspace's skills and the person's own, as checkboxes. A personal skill is used only by its owner's pets. */
export function SkillChecklist({
  workspaceId,
  chosen,
  onToggle,
}: {
  readonly workspaceId: string;
  readonly chosen: readonly string[];
  readonly onToggle: (skill: SkillSummary, on: boolean) => void;
}): ReactNode {
  const client = useApiClient();
  const [library, setLibrary] = useState<readonly SkillSummary[] | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    void Promise.all([client.query(skills.list(workspaceId)), client.query(skills.list())])
      .then(([shared, mine]) => {
        setLibrary([...shared, ...mine]);
      })
      .catch(() => {
        setFailed(true);
      });
  }, [client, workspaceId]);

  return (
    <>
      {failed ? <Text role="alert">The skills could not be loaded.</Text> : null}
      {library === null && !failed ? <Text role="status">Loading skills…</Text> : null}
      {library?.length === 0 ? (
        <Text variant="note">No skills yet. Add them in Settings, under AI or Workspace.</Text>
      ) : null}
      {library?.map((skill) => (
        <Checkbox
          key={skill.id}
          label={`${skill.name}${skill.scope === 'personal' ? ' (yours)' : ''}`}
          checked={chosen.includes(skill.id)}
          onChange={(event) => {
            onToggle(skill, event.currentTarget.checked);
          }}
        />
      ))}
      <Text variant="note" tone="muted">
        Skills enabled here are given to the companions in this chat and may be quoted in its
        messages.
      </Text>
      <Text variant="note" tone="muted">
        Your own skills are used only by your companions, never by anyone else&apos;s.
      </Text>
    </>
  );
}

/**
 * The skills a chat turns on. A workspace skill is used by every pet answering here; a personal one
 * only by the pets of its owner. Each tick saves at once, and ticking again undoes it.
 */
export function ChatSkills({
  compact = false,
  itemId,
  workspaceId,
}: {
  readonly compact?: boolean;
  readonly itemId: string;
  readonly workspaceId: string;
}): ReactNode {
  const client = useApiClient();
  const [open, setOpen] = useState(false);
  const [chosen, setChosen] = useState<readonly string[]>([]);
  const [notice, setNotice] = useState('');
  const panelId = useId();

  useEffect(() => {
    void client
      .query(skills.enabled(itemId), { forceRefresh: true })
      .then((enabled) => {
        setChosen(enabled.map((skill) => skill.id));
      })
      .catch(() => {
        setNotice('The skills could not be loaded.');
      });
  }, [client, itemId]);

  async function toggle(skill: SkillSummary, on: boolean): Promise<void> {
    const before = chosen;
    const next = on ? [...before, skill.id] : before.filter((id) => id !== skill.id);
    setChosen(next);
    try {
      await client.execute(skills.setEnabled(itemId, next));
      setNotice(`${skill.name} is ${on ? 'on' : 'off'} for this chat.`);
    } catch (cause) {
      setChosen(before);
      setNotice(isNixApiError(cause) ? (cause.detail ?? 'Not saved.') : 'Not saved.');
    }
  }

  const panel = (
    <fieldset id={panelId} aria-label="Skills for this chat" className="flex flex-col gap-1">
      <SkillChecklist
        workspaceId={workspaceId}
        chosen={chosen}
        onToggle={(skill, on) => void toggle(skill, on)}
      />
      {notice === '' ? null : <Text role="status">{notice}</Text>}
    </fieldset>
  );
  if (compact)
    return (
      <Popover
        label="Skills for this chat"
        className="w-96"
        trigger={(trigger) => (
          <Button
            {...trigger}
            variant="subtle"
            title="Skills"
            aria-label={chosen.length ? `Skills, ${String(chosen.length)} on` : 'Skills'}
            className="shrink-0"
          >
            <Icon icon={WandSparkles} size="sm" />
            <Text as="span" variant="bodySmall" className="hidden @md:inline">
              Skills
            </Text>
            {chosen.length ? (
              <Text variant="note" as="span" tone="accent">
                {chosen.length}
              </Text>
            ) : null}
          </Button>
        )}
      >
        {panel}
      </Popover>
    );
  return (
    <div className="flex flex-col gap-2 px-3 @sm:px-4">
      <Button
        variant="ghost"
        className="justify-between"
        aria-expanded={open}
        aria-controls={open ? panelId : undefined}
        onClick={() => {
          setOpen(!open);
        }}
      >
        <Text as="span" variant="bodySmall">
          Skills{chosen.length > 0 ? `: ${String(chosen.length)} on` : ''}
        </Text>
        <Icon icon={open ? ChevronUp : ChevronDown} />
      </Button>
      {open ? panel : null}
    </div>
  );
}
