import { pets, type PetCall, type PetSettings } from '@nix/api-client';
import { useRouteDialog } from '@nix/web-foundation/layout/route-dialog-context';
import {
  readReadWithoutAsking,
  readWorkspaceAccess,
  writeWorkspaceAccess,
} from '@nix/web-foundation/lib/device-preferences';
import { useParams } from 'react-router';
import { petProviderLabels } from '../catalog';
import { memoryModeOf } from '../memory-mode';
import { useMediaLauncher } from './media-host';
import { Phone } from 'lucide-react';
import { PetProviderKeys } from '../pet-provider-keys';
import { Button, Checkbox, Field, Icon, Select, Text } from '@nix/ui';
import { browserStorage, readStoredJson } from '@nix/web-foundation/lib/browser-storage';
import { writeStored } from '@nix/web-foundation/lib/stored-setting';
import { useSessionStore } from '@nix/web-foundation/lib/session-store';
import { useApiClient } from '@nix/web-platform/api/api-client-provider';
import { useEffect, useState, useSyncExternalStore, type ReactElement } from 'react';
import { z } from 'zod';

const preferenceSchema = z.object({
  verbal: z.boolean().default(false),
  payer: z.enum(['', 'personal', 'instance']),
  minutes: z.int().min(1).max(60),
  keep: z.enum(['summary', 'transcript', 'note', 'discard']),
});
export type Preferences = z.infer<typeof preferenceSchema>;
export type CallPayer = Exclude<Preferences['payer'], ''>;
export const keepChoices = {
  summary: 'Save summary',
  transcript: 'Save transcript',
  note: 'Create note',
  discard: 'Discard',
} as const;

function readCallPreferences(owner: string) {
  const key = 'nix.calls.v1.' + owner;
  return {
    owner,
    key,
    value: readStoredJson<Preferences>(
      owner ? browserStorage() : undefined,
      key,
      preferenceSchema,
      {
        verbal: false,
        payer: '',
        minutes: 10,
        keep: 'discard',
      },
    ),
    stored: true,
  };
}

export function useCallPreferences(): {
  value: Preferences;
  stored: boolean;
  change: (next: Partial<Preferences>) => void;
} {
  const owner = useSessionStore((state) => state.profile?.subject ?? '');
  const [preferences, setPreferences] = useState(() => readCallPreferences(owner));
  const current = preferences.owner === owner ? preferences : readCallPreferences(owner);
  if (current !== preferences) setPreferences(current);
  return {
    value: current.value,
    stored: current.stored,
    change(next: Partial<Preferences>) {
      const value = preferenceSchema.parse({ ...current.value, ...next });
      setPreferences({
        ...current,
        value,
        stored: Boolean(owner) && writeStored(current.key, JSON.stringify(value)),
      });
    },
  };
}

export function useCallInfo(): { info: PetCall | null; error: string; reload: () => void } {
  const client = useApiClient();
  const [info, setInfo] = useState<PetCall | null>(null);
  const [error, setError] = useState('');
  const [revision, setRevision] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    void client.execute(pets.call({ operation: 'info' }), { signal: controller.signal }).then(
      (value) => {
        if (!controller.signal.aborted) {
          setInfo(value);
          setError('');
        }
      },
      () => {
        if (!controller.signal.aborted) setError('Could not check call access.');
      },
    );
    return () => {
      controller.abort();
    };
  }, [client, revision]);
  return {
    info,
    error,
    reload() {
      setInfo(null);
      setError('');
      setRevision((r) => r + 1);
    },
  };
}

export function eligible(info: PetCall | null, payer: Preferences['payer']): boolean {
  return (
    info?.state === 'ready' &&
    (payer === 'personal' ? Boolean(info.keyHint) : payer === 'instance' && info.instanceAvailable)
  );
}

export function effectivePayer(
  info: PetCall | null,
  remembered: Preferences['payer'],
): Preferences['payer'] {
  const personal = eligible(info, 'personal');
  const instance = eligible(info, 'instance');
  if (personal && instance) return remembered;
  if (personal) return 'personal';
  return instance ? 'instance' : '';
}

function payerName(payer: CallPayer): string {
  return payer === 'personal' ? 'Personal key' : 'Instance key';
}

function watchApprovalMode(refresh: () => void) {
  window.addEventListener('storage', refresh);
  window.addEventListener('nix-pet-device-changed', refresh);
  return () => {
    window.removeEventListener('storage', refresh);
    window.removeEventListener('nix-pet-device-changed', refresh);
  };
}

const enabled = z.boolean();

export function useCallReadPreference(): boolean {
  return useSyncExternalStore(watchApprovalMode, readReadWithoutAsking, () => false);
}

interface ApprovalMode {
  readonly checked: boolean;
  readonly read: () => boolean;
  readonly error: boolean;
  readonly change: (next: boolean) => void;
}

export function useAllowEverything(workspaceId?: string, petId?: string): ApprovalMode {
  const owner = useSessionStore((state) => state.profile?.subject);
  const key =
    owner && workspaceId && petId ? `nix.calls.allowAll.${owner}.${workspaceId}.${petId}` : '';
  const read = () => !!key && readStoredJson(browserStorage(), key, enabled, false);
  const checked = useSyncExternalStore(watchApprovalMode, read, () => false);
  const [error, setError] = useState(false);
  return {
    checked,
    read,
    error,
    change(next: boolean) {
      setError(!key || !writeStored(key, next ? 'true' : null));
      window.dispatchEvent(new Event('nix-pet-device-changed'));
    },
  };
}

export function AllowEverythingSetting({ mode }: { readonly mode: ApprovalMode }): ReactElement {
  return (
    <div className="flex flex-col gap-1">
      <Checkbox
        label="Allow everything without asking"
        checked={mode.checked}
        onChange={(event) => {
          mode.change(event.currentTarget.checked);
        }}
      />
      <Text variant="note">
        On calls with this companion in this workspace, share permitted results with OpenAI and
        apply eligible changes automatically. Skip actions that require review.
      </Text>
      {mode.error ? (
        <Text role="alert" variant="note">
          Could not save this setting on this device.
        </Text>
      ) : null}
    </div>
  );
}

export function VoiceApprovalSetting({
  options,
}: {
  readonly options: ReturnType<typeof useCallPreferences>;
}): ReactElement {
  return (
    <div className="flex flex-col gap-1">
      <Checkbox
        label="Allow verbal approvals"
        checked={options.value.verbal}
        onChange={(event) => {
          options.change({ verbal: event.currentTarget.checked });
        }}
      />
      <Text variant="note">
        When approval is needed, say “Approve” and the code your companion reads aloud, or
        “Decline”. Anyone near your microphone can answer. Sensitive changes still require a click.
      </Text>
    </div>
  );
}

export function Billing({
  options,
  access,
  compact = false,
  attemptPayer = null,
  onPayerChange,
}: {
  readonly compact?: boolean;
  readonly options: ReturnType<typeof useCallPreferences>;
  readonly access: ReturnType<typeof useCallInfo>;
  readonly attemptPayer?: CallPayer | null;
  readonly onPayerChange?: () => void;
}): ReactElement {
  const { value, change, stored } = options;
  const { info, error, reload } = access;
  if (error)
    return (
      <div>
        <Text role="alert">{error}</Text>
        <Button type="button" variant="secondary" onClick={reload}>
          Check again
        </Button>
      </div>
    );
  if (!info)
    return (
      <Text role="status" variant="note">
        Checking call access…
      </Text>
    );
  if (info.state === 'disabled')
    return <Text variant="note">Calls are turned off on this server.</Text>;
  const both = eligible(info, 'personal') && eligible(info, 'instance');
  const available = effectivePayer(info, value.payer);
  const payer = attemptPayer ?? available;
  const attemptUnavailable = attemptPayer !== null && !eligible(info, attemptPayer);
  function choose(payer: CallPayer) {
    change({ payer });
    onPayerChange?.();
  }
  return (
    <>
      <div
        className={
          compact
            ? 'flex items-end gap-2 text-left [&_label]:text-call-light/90 [&_select]:rounded-lg [&_select]:border-call-light/25 [&_select]:bg-call-light/10 [&_select]:text-call-light [&_option]:bg-background [&_option]:text-foreground [&_svg]:text-call-light'
            : 'grid min-w-0 grid-cols-2 items-end gap-3'
        }
      >
        {both ? (
          <Field
            label="Bill this call to"
            className={compact ? 'min-w-0 grow' : 'col-span-2 min-w-0'}
          >
            {(control) => (
              <Select
                {...control}
                value={payer}
                onChange={(e) => {
                  const choice = preferenceSchema.shape.payer.parse(e.currentTarget.value);
                  if (choice) choose(choice);
                }}
              >
                <option value="" disabled>
                  Choose a key
                </option>
                <option value="personal">
                  {compact ? 'Personal key' : 'Personal · ending ' + (info.keyHint ?? '')}
                </option>
                <option value="instance">{compact ? 'Instance key' : 'Instance · shared'}</option>
              </Select>
            )}
          </Field>
        ) : null}
        {!compact ? (
          <>
            <Field label="Time limit" className="min-w-0 shrink-0">
              {(control) => (
                <Select
                  {...control}
                  value={value.minutes}
                  onChange={(e) => {
                    change({ minutes: Number(e.currentTarget.value) });
                  }}
                >
                  {[1, 5, 10, 15, 30, 45, 60].map((n) => (
                    <option key={n} value={n}>
                      {n} min
                    </option>
                  ))}
                </Select>
              )}
            </Field>
            <KeepChoice
              label="After each call"
              value={value.keep}
              onChange={(keep) => {
                change({ keep });
              }}
            />
          </>
        ) : null}
      </div>
      {attemptUnavailable ? (
        <div className="flex flex-wrap items-center gap-2">
          <Text role="status" variant="note">
            {payerName(attemptPayer)} is unavailable.
          </Text>
          {available ? (
            <Button
              type="button"
              variant="secondary"
              onClick={() => {
                choose(available);
              }}
            >
              Use {payerName(available).toLowerCase()}
            </Button>
          ) : null}
        </div>
      ) : null}
      {compact && !info.instanceAvailable && !info.keyHint ? (
        <Text variant="note">Add a personal key in Settings under AI, then Calls.</Text>
      ) : null}
      {compact ? null : (
        <Text variant="note" tone="muted">
          Your remaining allowance may shorten the call. Nix asks what to keep every time.
        </Text>
      )}
      {!stored ? (
        <Text variant="note" role="status">
          This browser could not remember your choice.
        </Text>
      ) : null}
    </>
  );
}

export function KeepChoice({
  value,
  onChange,
  label,
}: {
  readonly value: Preferences['keep'];
  readonly onChange: (choice: Preferences['keep']) => void;
  readonly label: string;
}): ReactElement {
  return (
    <Field label={label} className="min-w-0">
      {(control) => (
        <Select
          {...control}
          value={value}
          onChange={(e) => {
            onChange(preferenceSchema.shape.keep.parse(e.currentTarget.value));
          }}
        >
          {Object.entries(keepChoices).map(([key, name]) => (
            <option key={key} value={key}>
              {name}
            </option>
          ))}
        </Select>
      )}
    </Field>
  );
}

interface SettingsProps {
  readonly settings?: PetSettings;
  readonly chatProvider?: string | undefined;
  readonly onKeyPending?: (value: boolean) => void;
  readonly pending?: boolean;
}

export function CallSettings({
  settings,
  pending,
  chatProvider,
  onKeyPending,
}: SettingsProps): ReactElement {
  const launch = useMediaLauncher();
  const route = useRouteDialog();
  const { workspaceId } = useParams();
  const activePet = settings?.enabled
    ? settings.profiles.find((pet) => pet.id === settings.activePetId)
    : null;
  const providerName = activePet ? petProviderLabels[activePet.provider] : chatProvider;
  const access = useCallInfo();
  const preferences = useCallPreferences();
  const [keyPending, setKeyPending] = useState(false);
  const [workspaceAccess, setWorkspaceAccess] = useState(() =>
    workspaceId && activePet ? readWorkspaceAccess(workspaceId, activePet.id) : false,
  );
  const mode = useAllowEverything(workspaceId, activePet?.id);
  const ready = access.info?.state === 'ready';
  const hasKey = Boolean(access.info?.keyHint) || access.info?.instanceAvailable === true;
  const canLaunch = launch && settings && workspaceId && ready && activePet;
  return (
    <section aria-label="Companion calls" className="flex min-w-0 flex-col gap-4">
      <div className="flex min-w-0 flex-wrap items-center justify-between gap-3">
        <div className="min-w-0 grow basis-48">
          <Text as="h3" variant="h5">
            OpenAI voice
          </Text>
          <Text variant="note" tone="muted">
            GPT-Live 1.2
            {providerName && providerName !== 'OpenAI' ? ' · Chat stays on ' + providerName : null}
          </Text>
        </div>
        {canLaunch ? (
          <Button
            type="button"
            variant="primary"
            className="w-full max-w-full @sm:w-auto"
            disabled={pending === true || keyPending || !hasKey}
            onClick={(event) => {
              launch(
                {
                  kind: 'call',
                  pet: activePet,
                  memoryMode: memoryModeOf(settings),
                  workspaceAccess,
                  applyWithoutAsking: workspaceAccess && activePet.applyWithoutAsking,
                  held: false,
                },
                event.currentTarget,
              );
              if (route?.kind === 'settings') route.close();
            }}
          >
            <Icon icon={Phone} size="sm" className="shrink-0" />
            <span className="min-w-0 truncate">Open call with {activePet.name}</span>
          </Button>
        ) : null}
      </div>
      {launch && settings && workspaceId && ready && (pending || keyPending || !activePet) ? (
        <Text variant="note" tone="muted">
          {pending || keyPending
            ? 'Save or clear your changes before opening a call.'
            : 'In Chat, add a companion, turn on “Show companion in my workspaces” and save.'}
        </Text>
      ) : null}
      {access.info && ready ? (
        <PetProviderKeys
          provider="openai"
          onKeyPending={onKeyPending}
          collapsible
          callAccess={{
            keyHint: access.info.keyHint ?? null,
            instanceAvailable: access.info.instanceAvailable,
            refresh: access.reload,
            onPending: setKeyPending,
          }}
        />
      ) : null}
      <div className="flex min-w-0 flex-col gap-2">
        <Billing options={preferences} access={access} />
      </div>
      {ready ? (
        <div className="flex min-w-0 flex-col gap-3 border-t border-divider pt-4">
          <Text as="h4" variant="h5">
            Access &amp; privacy
          </Text>
          {workspaceId && activePet ? (
            <div className="flex flex-col gap-1">
              <Checkbox
                label="Allow workspace access"
                checked={workspaceAccess}
                onChange={(event) => {
                  const allowed = event.currentTarget.checked;
                  setWorkspaceAccess(allowed);
                  if (!allowed && mode.checked) mode.change(false);
                  writeWorkspaceAccess(workspaceId, activePet.id, allowed);
                  window.dispatchEvent(new Event('nix-pet-device-changed'));
                }}
              />
              <Text variant="note" tone="muted">
                {workspaceAccess
                  ? 'Your companion can read and edit items you have access to.'
                  : 'Your companion can talk with you without reading or editing this workspace.'}{' '}
                This setting applies to chat and calls on this device.
              </Text>
            </div>
          ) : null}
          {workspaceId && activePet && workspaceAccess ? (
            <AllowEverythingSetting mode={mode} />
          ) : null}
          {!(workspaceAccess && mode.checked) ? (
            <VoiceApprovalSetting options={preferences} />
          ) : null}
          <Text variant="note" tone="muted">
            OpenAI receives your voice, companion instructions, enabled memories, action results and
            any video you choose to share. Your companion can see other apps during screen sharing
            but can’t control them.
          </Text>
          <Text variant="note" tone="muted">
            Discard removes the conversation and pending memories. Completed changes and billing
            stay on record.
          </Text>
        </div>
      ) : null}
    </section>
  );
}
