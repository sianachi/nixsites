import { Button, Icon, Input, Text } from '@nix/ui';
import { usePetDraft } from '@nix/web-foundation/lib/pet-drafts';
import { useAiConfigured } from '@nix/web-platform/api/use-ai-configured';
import { usePetSettings } from '@nix/web-platform/api/use-pet-settings';
import type { ViewRendererProps } from '@nix/web-views/core/view-kinds';
import { useWorkspace } from '@nix/web-workspaces/workspaces/workspace-context';
import { Check, LoaderCircle, RefreshCw } from 'lucide-react';
import { useEffect, useRef, useState, type ReactNode } from 'react';

import { useOpenChat } from '../pets/use-open-chat';
import OpenUiBlock from './openui-block';
import { withContainer } from './starter-program';

// shortcut: Refresh remounts the block, which reruns every Query, but the block does not say when
// they finish, so the spinner runs a fixed moment; expose a "settled" callback to make it exact.
const SPIN_MS = 600;

function time(at: Date): string {
  return at.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
}

export default function CustomView({ container, view }: ViewRendererProps): ReactNode {
  const { workspaceId } = useWorkspace();
  const aiConfigured = useAiConfigured();
  const petId = usePetSettings().saved?.settings.activePetId ?? '';
  const openChat = useOpenChat();
  const rootItemId = container.itemId ?? undefined;
  const [, setDraft] = usePetDraft(workspaceId, petId, rootItemId);
  const program = view.program ?? '';
  const empty = program.trim() === '';
  const [loadedAt, setLoadedAt] = useState(() => new Date());
  const [round, setRound] = useState(0);
  const [phase, setPhase] = useState<'idle' | 'spinning' | 'done'>('idle');
  const [request, setRequest] = useState('');
  const timer = useRef<number | undefined>(undefined);
  useEffect(
    () => () => {
      window.clearTimeout(timer.current);
    },
    [],
  );

  function refresh() {
    setRound((current) => current + 1);
    setLoadedAt(new Date());
    setPhase('spinning');
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => {
      setPhase('done');
    }, SPIN_MS);
  }

  // The request lands in this item's chat as an unsent message, so the person sends it there.
  function ask(message: string) {
    setDraft(`About the view "${view.name}": ${message}`);
    openChat(container.itemId);
  }

  return (
    <div className="flex min-w-0 flex-col gap-2 p-4">
      <div className="flex min-w-0 flex-wrap items-center gap-2">
        <Text variant="caption" tone="muted" className="rounded-full border border-divider px-2">
          Managed by AI
        </Text>
        <Text variant="caption" tone="muted" className="flex-1" aria-live="polite">
          Updated {time(loadedAt)}
        </Text>
        {empty ? null : (
          <Button variant="secondary" onClick={refresh} aria-label="Refresh">
            <Icon
              icon={phase === 'spinning' ? LoaderCircle : phase === 'done' ? Check : RefreshCw}
              size="sm"
              className={phase === 'spinning' ? 'animate-spin motion-reduce:animate-none' : ''}
            />
            Refresh
          </Button>
        )}
      </div>
      {empty ? (
        <Text variant="note">This view has no program yet. Ask AI to add one.</Text>
      ) : (
        <OpenUiBlock
          key={`${view.id}:${program}:${String(round)}`}
          source={withContainer(program, container.itemId)}
          workspaceIds={[workspaceId]}
          stateKey={`view:${container.itemId ?? 'root'}:${view.id}`}
          onAsk={aiConfigured ? ask : undefined}
          fallback={
            <Text variant="note" role="alert">
              This view could not render. Ask AI to fix it.
            </Text>
          }
        />
      )}
      {aiConfigured ? (
        <form
          className="flex min-w-0 flex-wrap items-center gap-2"
          onSubmit={(event) => {
            event.preventDefault();
            const message = request.trim();
            if (message === '') return;
            ask(message);
            setRequest('');
          }}
        >
          <Input
            aria-label="Ask AI to change this view"
            placeholder="Ask AI to change this view"
            className="min-w-0 flex-1"
            value={request}
            onChange={(event) => {
              setRequest(event.currentTarget.value);
            }}
          />
          <Button type="submit" disabled={request.trim() === ''}>
            Ask AI
          </Button>
        </form>
      ) : null}
      {empty ? null : (
        <details className="text-sm">
          <summary className="cursor-pointer any-pointer-coarse:min-h-11">
            How this view is made
          </summary>
          <pre className="mt-2 max-h-80 overflow-auto whitespace-pre-wrap rounded-md border border-divider p-3 text-xs">
            {program}
          </pre>
        </details>
      )}
    </div>
  );
}
