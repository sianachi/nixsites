import { isRecord } from '../shared/util.ts';

export const PROVIDER_ERROR_HEADER = 'X-Nix-Provider-Error';

export class ProviderThreadUnavailableError extends Error {
  constructor() {
    super("that conversation's thread is no longer available; start a new one");
  }
}

export class ModelSelectionError extends Error {
  readonly token: string;

  constructor(provider: string, issue: 'model_unavailable' | 'model_tools_unsupported') {
    super(issue === 'model_unavailable' ? 'model is unavailable' : 'model does not support tools');
    this.token = `${provider}.${issue}`;
  }
}

export class ProviderFailure extends Error {
  readonly provider: string;
  readonly status: number;
  readonly code: string;
  readonly retryDelayMs: number | undefined;

  constructor(provider: string, status: number, code: string, retryDelayMs?: number) {
    super('');
    this.provider = provider;
    this.status = status;
    this.code = code;
    this.retryDelayMs = retryDelayMs;
    const message = providerFailureMessage(provider, this.token());
    this.message =
      message !== ''
        ? status === 200
          ? message
          : `${message} (HTTP ${String(status)})`
        : `${provider} answered HTTP ${String(status)}`;
  }

  token(): string {
    return this.code === '' ? '' : `${this.provider}.${this.code}.${String(this.status)}`;
  }
}

export function providerFailureToken(error: unknown): string {
  if (error instanceof ModelSelectionError) return error.token;
  return error instanceof ProviderFailure ? error.token() : '';
}

/** Only fixed messages cross the provider boundary; error text is used for classification only. */
export function providerFailureMessage(provider: string, token: string): string {
  if (!token.startsWith(`${provider}.`)) return '';
  const issue = token.slice(provider.length + 1);
  if (provider === 'openai') return openAiFailureMessage(issue);
  if (provider !== 'anthropic' && provider !== 'openrouter') return '';
  const name = provider === 'anthropic' ? 'Claude' : 'OpenRouter';
  switch (issue) {
    case 'credit_balance.400':
    case 'credit_balance.402':
    case 'credit_balance.429':
      if (provider !== 'anthropic' && token.endsWith('.400')) return '';
      return `${name} reports that this API key has insufficient credit. Check API billing for the key, then try again.`;
    case 'authentication.401':
      return `${name} rejected the API key. Update it in Settings > Pets.`;
    case 'permission.403':
      return `${name} refused access for this API key. Check the key's permissions and API access.`;
    case 'rate_limited.429':
      return `${name} is rate limiting this API key. Wait briefly, then try again.`;
    case 'spend_limit.400':
    case 'spend_limit.429':
      return provider === 'anthropic'
        ? 'Claude reports that an API spending limit has been reached. Check spend limits in the Claude Console and retry when access resumes.'
        : '';
    case 'overloaded.503':
    case 'overloaded.529':
      return `${name} is temporarily unavailable. Try again in a moment.`;
    case 'stream_overloaded.200':
      return provider === 'anthropic'
        ? 'Claude became overloaded during the response. Try again in a moment.'
        : '';
    case 'stream_truncated.200':
      return provider === 'anthropic' ? 'Claude ended the response early. Try again.' : '';
    case 'stream_read_error.200':
      return provider === 'anthropic' ? 'The connection to Claude was interrupted. Try again.' : '';
    case 'stream_error.200':
      return provider === 'anthropic'
        ? 'Claude reported an error during the response. Try again.'
        : '';
    case 'invalid_request.400':
      return provider === 'anthropic'
        ? 'Claude rejected the request for this model. Try a different model.'
        : '';
    case 'model_unavailable.404':
      return provider === 'anthropic'
        ? 'Claude could not use the selected model. Choose an available model.'
        : '';
    case 'models_rejected.400':
      return provider === 'anthropic'
        ? `${name} rejected model discovery for this API key. Check its API access and billing, then try again.`
        : '';
    default:
      return '';
  }
}

function openAiFailureMessage(issue: string): string {
  switch (issue) {
    case 'authentication.401':
      return 'OpenAI rejected the API key. Update it in Settings > Pets.';
    case 'permission.403':
      return 'OpenAI refused access for this API key. Check the key’s permissions and available models.';
    case 'credit_balance.200':
    case 'credit_balance.400':
    case 'credit_balance.402':
    case 'credit_balance.429':
      return 'OpenAI reports a billing or usage limit. Check the API project’s billing and limits.';
    case 'spend_limit.200':
    case 'spend_limit.400':
    case 'spend_limit.429':
      return 'The OpenAI API key, project, or organization has reached its spend limit.';
    case 'rate_limited.200':
    case 'rate_limited.429':
      return 'OpenAI is rate limiting this API key. Wait briefly, then try again.';
    case 'model_unavailable.400':
    case 'model_unavailable.404':
      return 'OpenAI could not use the selected model. Choose one available to your API key.';
    case 'models_rejected.400':
      return 'OpenAI rejected model discovery for this API key. Check its API access.';
    case 'invalid_request.400':
      return 'OpenAI rejected the request for this model. Try a smaller message or a different model.';
    case 'overloaded.500':
    case 'overloaded.502':
    case 'overloaded.503':
    case 'overloaded.504':
      return 'OpenAI is temporarily unavailable. Try again in a moment.';
    case 'stream_truncated.200':
      return 'The connection to OpenAI ended before the response finished. Try again.';
    case 'stream_incomplete.200':
      return 'OpenAI stopped before finishing the response. Review any tool receipts before retrying.';
    case 'stream_error.200':
      return 'OpenAI reported an error during the response. Review any tool receipts before retrying.';
    default:
      return '';
  }
}

export function openAiQuotaCode(code: unknown): string {
  switch (code) {
    case 'insufficient_quota':
    case 'billing_hard_limit_reached':
    case 'billing_not_active':
    case 'credit_balance_exhausted':
    case 'organization_usage_limit_exceeded':
      return 'credit_balance';
    case 'organization_spend_limit_exceeded':
    case 'project_spend_limit_exceeded':
    case 'api_key_spend_limit_exceeded':
      return 'spend_limit';
    default:
      return '';
  }
}

/** Reads a provider body, refusing to hold more than `limit` bytes. */
export async function readBounded(response: Response, limit: number): Promise<string> {
  const reader = response.body?.getReader() as ReadableStreamDefaultReader<Uint8Array> | undefined;
  if (reader === undefined) return '';
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.length;
    if (size > limit) {
      void reader.cancel();
      throw new Error('provider response too large');
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks).toString('utf8');
}

export async function providerResponseError(
  provider: string,
  response: Response,
  models: boolean,
): Promise<ProviderFailure> {
  let code = '';
  switch (response.status) {
    case 401:
      code = 'authentication';
      break;
    case 403:
      code = 'permission';
      break;
    case 404:
      if ((provider === 'anthropic' || provider === 'openai') && !models)
        code = 'model_unavailable';
      break;
    case 402:
      code = 'credit_balance';
      break;
    case 500:
    case 502:
    case 504:
      if (provider === 'openai') code = 'overloaded';
      break;
    case 503:
    case 529:
      code = 'overloaded';
      break;
    case 400:
    case 429:
      if (provider === 'anthropic') code = await anthropicRequestErrorCode(response, models);
      if (provider === 'openai') code = await openAiRequestErrorCode(response, models);
      if (code === '' && response.status === 429) code = 'rate_limited';
      break;
    default:
      break;
  }
  void response.body?.cancel().catch(() => undefined);
  return new ProviderFailure(
    provider,
    response.status,
    code,
    code === 'spend_limit' ||
      (provider === 'openai' &&
        (code === 'credit_balance' || response.headers.get('x-should-retry') === 'false'))
      ? undefined
      : retryDelay(response, code === 'overloaded'),
  );
}

async function openAiRequestErrorCode(response: Response, models: boolean): Promise<string> {
  const fallback = response.status === 400 ? (models ? 'models_rejected' : 'invalid_request') : '';
  try {
    const envelope: unknown = JSON.parse(await readBounded(response, 4 << 10));
    const error = isRecord(envelope) ? envelope.error : undefined;
    if (!isRecord(error)) return fallback;
    return (
      openAiQuotaCode(error.code ?? error.type) ||
      (error.code === 'model_not_found' ? 'model_unavailable' : fallback)
    );
  } catch {
    return fallback;
  }
}

async function anthropicRequestErrorCode(response: Response, models: boolean): Promise<string> {
  try {
    const envelope: unknown = JSON.parse(await readBounded(response, 4 << 10));
    const error = isRecord(envelope) ? envelope.error : undefined;
    if (!isRecord(error)) return '';
    if (response.status === 429) {
      return error.type === 'rate_limit_error' &&
        isRecord(error.details) &&
        error.details.error_code === 'enforced_spend_limit_reached'
        ? 'spend_limit'
        : '';
    }
    if (
      error.type !== 'invalid_request_error' ||
      typeof error.message !== 'string' ||
      error.message === ''
    )
      return '';
    const message = error.message.toLowerCase();
    if (
      message.startsWith('you have reached your specified api usage limits') ||
      message.startsWith('you have reached your specified workspace api usage limits')
    )
      return 'spend_limit';
    if (
      message.includes('credit balance') &&
      (message.includes('too low') || message.includes('insufficient'))
    )
      return 'credit_balance';
    return models ? 'models_rejected' : 'invalid_request';
  } catch {
    return '';
  }
}

/** Honor a short Retry-After, with a default delay for overload. */
export function retryDelay(
  response: Response,
  overloaded = response.status === 503 || response.status === 529,
): number | undefined {
  if (!overloaded && response.status !== 429) return;
  const header = response.headers.get('retry-after');
  if (header === null) return overloaded ? 1000 : undefined;
  const delayMs = /^\d+$/.test(header) ? Number(header) * 1000 : Date.parse(header) - Date.now();
  return Number.isFinite(delayMs) && delayMs <= 5000 ? Math.max(0, delayMs) : undefined;
}
