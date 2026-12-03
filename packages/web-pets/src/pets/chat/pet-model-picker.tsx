import { isNixApiError, pets, type PetConnection, type PetProfile } from '@nix/api-client';
import { Button, Field, Select, Text } from '@nix/ui';
import { useEffect, useState, type ReactElement } from 'react';
import {
  readConversationModel,
  writeConversationModel,
} from '@nix/web-foundation/lib/device-preferences';
import { useApiClient } from '@nix/web-platform/api/api-client-provider';

export function useChatModels(chatId: string): {
  modelFor: (pet: PetProfile) => string;
  chooseModel: (pet: PetProfile, model: string) => void;
} {
  // A provider change must not carry another provider's model into the new connection.
  const key = (pet: PetProfile) => [chatId, pet.id, pet.provider].join(':');
  const [choices, setChoices] = useState<Readonly<Record<string, string>>>({});
  return {
    modelFor: (pet: PetProfile) =>
      choices[key(pet)] ?? readConversationModel(chatId, pet.id, pet.provider),
    chooseModel: (pet: PetProfile, model: string) => {
      writeConversationModel(chatId, pet.id, pet.provider, model);
      setChoices((current) => ({ ...current, [key(pet)]: model }));
    },
  };
}

export function PetModelPicker({
  pet,
  label,
  value,
  onChange,
  disabled = false,
}: {
  readonly pet: PetProfile;
  readonly label: string;
  readonly value: string;
  readonly onChange: (model: string) => void;
  readonly disabled?: boolean;
}): ReactElement {
  const client = useApiClient();
  const [initialModel] = useState(value || pet.model);
  const [catalog, setCatalog] = useState<PetConnection | null>(null);
  const [error, setError] = useState('');
  const [attempt, setAttempt] = useState(0);
  const petId = pet.id;

  useEffect(() => {
    const controller = new AbortController();
    void client
      .execute(pets.runtime({ operation: 'models', petId, model: initialModel }), {
        signal: controller.signal,
      })
      .then(
        (result) => {
          if (!controller.signal.aborted) setCatalog(result);
        },
        (cause: unknown) => {
          if (controller.signal.aborted) return;
          setError(
            isNixApiError(cause) && cause.detail
              ? cause.detail
              : 'The provider models could not be loaded.',
          );
        },
      );
    return () => {
      controller.abort();
    };
  }, [client, petId, initialModel, attempt]);

  const models = (catalog?.models ?? []).filter((model) => model.supportsTools);
  const unavailable = value !== '' && !models.some((model) => model.id === value);
  const loading = catalog === null && !error;
  const empty = catalog !== null && models.length === 0;
  const connectionReason = catalog && catalog.status !== 'connected' ? catalog.reason : '';
  return (
    <div className="flex min-w-0 flex-col gap-1">
      <Field label={label}>
        {(control) => (
          <Select
            {...control}
            value={value}
            disabled={disabled || (loading && value === '')}
            onChange={(event) => {
              onChange(event.currentTarget.value);
            }}
          >
            <option value="">Companion default</option>
            {unavailable ? (
              <option value={value} disabled>
                {value} (saved choice)
              </option>
            ) : null}
            {models.map((model) => (
              <option key={model.id} value={model.id}>
                {model.name || model.id}
              </option>
            ))}
          </Select>
        )}
      </Field>
      {loading ? (
        <Text role="status" variant="note">
          Loading models…
        </Text>
      ) : null}
      {unavailable && !loading && !empty && !error ? (
        <Text variant="note">
          The saved model is unavailable for this chat. Choose another model.
        </Text>
      ) : null}
      {error || empty ? (
        <div className="flex flex-wrap items-center gap-2">
          <Text role="status" variant="note">
            {error ||
              connectionReason ||
              'This provider lists no models that support workspace tools.'}
          </Text>
          <Button
            type="button"
            variant="ghost"
            onClick={() => {
              setError('');
              setCatalog(null);
              setAttempt((current) => current + 1);
            }}
          >
            Retry model list
          </Button>
        </div>
      ) : null}
    </div>
  );
}
