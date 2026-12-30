import { petPlans, petRuns, pets } from '@nix/api-client';
import { Button, Field, Input, Text } from '@nix/ui';
import { useState, type ReactNode } from 'react';
import { Link, useNavigate } from 'react-router';
import { usePetDraft } from '@nix/web-foundation/lib/pet-drafts';
import { usePetSettings } from '@nix/web-platform/api/use-pet-settings';
import { useWorkspace } from '@nix/web-workspaces/workspaces/workspace-context';
import { DayData, DayRows, dayLink, type DayRow } from './day-widget-parts';

const WAITING = new Set(['waiting_for_approval', 'review_required', 'waiting_for_input']);
const brief = (text: string): string => (text.length > 80 ? `${text.slice(0, 80)}…` : text);

function PetRuns({ waiting }: { readonly waiting: boolean }): ReactNode {
  const { workspaceId } = useWorkspace();
  return (
    <DayData
      label={waiting ? 'Companion approvals' : 'Companion activity'}
      load={async (client, signal): Promise<DayRow[]> => {
        const [runs, plans] = await Promise.all([
          client.query(petRuns.listForWorkspace(workspaceId), { signal }),
          client.query(petPlans.list(workspaceId), { signal }),
        ]);
        return [
          ...runs.runs.map((run) => ({
            id: run.id,
            row: { itemId: run.itemId },
            title: brief(run.brief),
            status: run.status,
            at: run.updatedAt,
          })),
          // A plan waiting on you opens its review page; a run opens the item it ran on.
          ...plans.runs.map((plan) => ({
            id: plan.id,
            row: { href: `/w/${workspaceId}/pet/plans/${plan.id}/review` },
            title: brief(plan.brief),
            status: plan.status,
            at: plan.updatedAt,
          })),
        ]
          .filter((run) => !waiting || WAITING.has(run.status))
          .sort((a, b) => b.at.localeCompare(a.at))
          .map((run) => ({
            id: run.id,
            ...run.row,
            title: run.title,
            note: run.status.replaceAll('_', ' '),
          }));
      }}
    >
      {(rows) => (
        <DayRows
          rows={rows}
          empty={
            waiting
              ? 'No companion changes are waiting for you.'
              : 'Your companion has not done anything yet.'
          }
          seeAll={{ to: `/w/${workspaceId}/pet/activity`, label: 'Open companion activity' }}
        />
      )}
    </DayData>
  );
}

export function DayPetApprovals(): ReactNode {
  return <PetRuns waiting />;
}

export function DayPetActivity(): ReactNode {
  return <PetRuns waiting={false} />;
}

const dollars = (value: number): string => `$${value.toFixed(2)}`;

export function DayPetSpend(): ReactNode {
  const { workspaceId } = useWorkspace();
  return (
    <DayData
      label="Companion spend"
      load={(client, signal) => client.query(pets.usage(), { signal })}
    >
      {(usage) => (
        <div className="flex flex-col gap-1">
          <Text variant="h3">{dollars(usage.budget.spentUsd)}</Text>
          <Text variant="body" tone="muted">
            {usage.budget.limitUsd === null
              ? `${String(usage.total.turns)} turns this month, no monthly limit`
              : `of ${dollars(usage.budget.limitUsd)} this month, ${dollars(usage.budget.remainingUsd ?? 0)} left`}
          </Text>
          <Link className={dayLink} to={`/w/${workspaceId}/settings?tab=pets`}>
            Open AI settings
          </Link>
        </div>
      )}
    </DayData>
  );
}

/** Puts the line in the pet's own draft, then opens the chat with it ready to send. */
export function DayAskPet(): ReactNode {
  const { workspaceId } = useWorkspace();
  const { saved, loading } = usePetSettings();
  const navigate = useNavigate();
  const petId = saved?.settings.enabled ? saved.settings.activePetId : null;
  const [, setDraft] = usePetDraft(workspaceId, petId ?? '');
  const [text, setText] = useState('');
  if (petId === null)
    return (
      <Text variant="body" tone="muted">
        {loading
          ? 'Loading your companion…'
          : 'Turn your companion on in Settings to ask it things here.'}
      </Text>
    );
  return (
    <form
      className="flex min-w-0 flex-wrap items-end gap-2"
      onSubmit={(event) => {
        event.preventDefault();
        if (!text.trim()) return;
        setDraft(text.trim());
        void navigate(`/w/${workspaceId}/pet`);
      }}
    >
      <div className="min-w-0 flex-1">
        <Field label="Ask your companion">
          {(control) => (
            <Input
              {...control}
              value={text}
              placeholder="What should I do first today?"
              onChange={(event) => {
                setText(event.target.value);
              }}
            />
          )}
        </Field>
      </div>
      <Button type="submit" disabled={!text.trim()}>
        Ask
      </Button>
    </form>
  );
}
