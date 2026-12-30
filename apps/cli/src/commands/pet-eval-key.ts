import {
  automations,
  isNixApiError,
  items,
  workspaces,
  pets,
  type PetProviderKey,
} from '@nix/api-client';
import type { Session } from '../session.ts';

export function requireLocalEvaluation(session: Session): void {
  for (const url of [session.endpoints.apiUrl, session.endpoints.collabUrl]) {
    const endpoint = new URL(url);
    if (
      !['localhost', '127.0.0.1', '[::1]'].includes(endpoint.hostname) ||
      !['http:', 'https:', 'ws:', 'wss:'].includes(endpoint.protocol) ||
      endpoint.username ||
      endpoint.password
    )
      throw new Error('Use a dedicated local Core and collaboration server for evaluations.');
  }
}

// Shared workspace semantics (including rejection of personal-only Daily notes)
// and a fresh fixture are part of the contract for both forms of the suite.
export async function requireAgentWorkspace(session: Session, workspaceId: string): Promise<void> {
  requireLocalEvaluation(session);
  const workspace = await session.client.query(workspaces.workspaceById(workspaceId), {
    forceRefresh: true,
  });
  if (
    workspace.id !== workspaceId ||
    workspace.lifecycleState !== 'active' ||
    workspace.canUseDailyNotes
  )
    throw new Error('Use an active, shared test workspace without personal daily notes.');
  for await (const item of session.client.paginate(items.listItems(workspaceId, { pageSize: 1 }), {
    forceRefresh: true,
  }))
    if (item.id) throw new Error('Use an empty evaluation workspace.');
  if (
    (await session.client.query(automations.list(workspaceId), { forceRefresh: true })).items.length
  )
    throw new Error('Use a test workspace without automation rules.');
}

// A Core rate refusal happens before dispatch. Re-read the current settings
// before one cleanup attempt after the specified delay. Never retry a turn,
// an approval, or a write whose outcome is uncertain.
export async function restoreAfterThrottle(restore: () => Promise<void>): Promise<void> {
  try {
    await restore();
  } catch (error) {
    if (!isNixApiError(error) || error.status !== 429 || error.code !== 'request.rate_limited')
      throw error;
    const seconds = error.retryAfterSeconds;
    if (seconds === undefined || !Number.isFinite(seconds) || seconds < 0 || seconds > 60)
      throw error;
    await new Promise<void>((resolve) => setTimeout(resolve, Math.max(1, seconds) * 1000));
    await restore();
  }
}

export type EvaluationKeyVariable = 'OPENAI_API_KEY_FOR_TEST' | 'OPENAI_API_KEY';

export function evaluationKeyVariable(options: {
  suite?: string;
  useTestKey?: boolean;
  useOpenaiKey?: boolean;
}): EvaluationKeyVariable | undefined {
  if (!options.useTestKey && !options.useOpenaiKey) return undefined;
  if (options.useTestKey && options.useOpenaiKey)
    throw new Error('Choose only one of --use-test-key and --use-openai-key.');
  if (options.suite !== 'agents') throw new Error('Temporary keys are only for agent evaluations.');
  return options.useOpenaiKey ? 'OPENAI_API_KEY' : 'OPENAI_API_KEY_FOR_TEST';
}

/** Runs only on explicit opt-in. The temporary credential travels through the same
 * interactive Core key store as Settings. Never replace an existing connection or
 * delete one the owner saved during the run. Only metadata is read back. */
export async function withEvaluationKey(
  session: Session,
  petId: string,
  env: NodeJS.ProcessEnv,
  run: () => Promise<void>,
  variable: EvaluationKeyVariable = 'OPENAI_API_KEY_FOR_TEST',
): Promise<void> {
  requireLocalEvaluation(session);
  if (session.authKind !== 'interactive')
    throw new Error('Sign in interactively to use a test key.');
  const key = env[variable]?.trim();
  if (!key) throw new Error(`${variable} is unavailable. No test key was used.`);
  const { settings } = await session.client.query(pets.settings(), { forceRefresh: true });
  const [profile] = settings.profiles;
  if (
    !settings.enabled ||
    settings.memoryMode !== 'off' ||
    settings.memories?.length ||
    settings.profiles.length !== 1 ||
    settings.activePetId !== petId ||
    profile?.id !== petId ||
    profile.provider !== 'openai' ||
    profile.instructions.trim() ||
    profile.applyWithoutAsking
  )
    throw new Error(
      'Use a fresh test account with one OpenAI pet, memory off, empty instructions and manual approvals.',
    );
  const providers = async () =>
    (await session.client.query(pets.providers(), { forceRefresh: true })).keys;
  if ((await providers()).length)
    throw new Error('This test account already has a provider key. No key was changed.');
  let saved: PetProviderKey;
  try {
    saved = await session.client.execute(pets.saveProviderKey('openai', key));
  } catch {
    throw new Error(
      'Could not confirm test key setup. Check Settings > AI on the local test account before retrying.',
    );
  }
  const disconnect = async () => {
    const current = (await providers()).find((entry) => entry.provider === 'openai');
    if (current) {
      if (current.savedAt !== saved.savedAt || current.keyHint !== saved.keyHint)
        throw new Error('Provider changed.');
      await session.client.execute(pets.removeProviderKey('openai'));
      if ((await providers()).some((entry) => entry.provider === 'openai'))
        throw new Error('Provider still connected.');
    }
  };
  const verifyRemoval = async () => {
    try {
      await restoreAfterThrottle(disconnect);
    } catch {
      // A failed cleanup needs attention even if the scenario also failed.
      // Never expose a raw provider error through the evaluation log.
      throw new Error(
        'Test key removal could not be verified. Check Settings > AI on the isolated test account.',
      );
    }
  };
  try {
    await run();
  } finally {
    await verifyRemoval();
  }
}
