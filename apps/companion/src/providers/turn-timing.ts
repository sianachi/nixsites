import { createHash } from 'node:crypto';

import type { Logger, ProviderUsage } from '../shared/types.ts';

/**
 * One turn's in-memory timing bookkeeping for the turn-completed log line and for the 15-minute
 * "thinking" expiry check: never persisted, never sent to the client, reset by start() at the
 * beginning of every send().
 */
export class TurnTiming {
  /** When the current turn began (ms); 0 if no turn has ever run. */
  started = 0;
  model = '';
  effort = '';
  firstToolAt = 0;
  /** When the first nonempty reply text arrived; 0 for a turn that showed none. */
  firstTextAt = 0;
  /** The first reasoning, tool or text, whichever came first: when the person first saw progress. */
  firstVisibleAt = 0;
  toolCount = 0;
  pendingMs = 0;
  usage: ProviderUsage | undefined;
  /** Cache tokens read/written per provider request of the turn, as "read/written" pairs. */
  cacheRounds = '';

  start(model: string, effort: string): void {
    this.started = Date.now();
    this.model = model;
    this.effort = effort;
    this.firstToolAt = 0;
    this.firstTextAt = 0;
    this.firstVisibleAt = 0;
    this.toolCount = 0;
    this.pendingMs = 0;
    this.usage = undefined;
  }

  /** Once per turn: separates a slow provider start from a delay after text begins. */
  textArrived(): void {
    if (this.firstTextAt === 0) this.firstTextAt = Date.now();
    this.progressShown();
  }

  /** Also called for the first text and the first tool, so it marks the first visible progress. */
  progressShown(): void {
    if (this.firstVisibleAt === 0) this.firstVisibleAt = Date.now();
  }

  toolRecorded(): void {
    if (this.firstToolAt === 0) this.firstToolAt = Date.now();
    this.progressShown();
    this.toolCount++;
  }

  toolClaimed(since: number): void {
    if (since !== 0) this.pendingMs += Date.now() - since;
  }

  /** One timing line for a finished turn: no message text, no id beyond a short hash of key. */
  log(logger: Logger | undefined, key: string, status: string): void {
    if (logger === undefined || this.started === 0) return;
    const attrs: Record<string, unknown> = {
      conversation: createHash('sha256').update(key).digest('hex').slice(0, 8),
      model: this.model === '' ? 'default' : this.model,
      effort: this.effort,
      status,
      total_ms: Date.now() - this.started,
      first_text_ms: this.firstTextAt === 0 ? -1 : this.firstTextAt - this.started,
      first_visible_ms: this.firstVisibleAt === 0 ? -1 : this.firstVisibleAt - this.started,
      first_tool_ms: this.firstToolAt === 0 ? -1 : this.firstToolAt - this.started,
      tool_calls: this.toolCount,
      pending_ms: this.pendingMs,
    };
    if (this.usage !== undefined) {
      attrs.input_tokens = this.usage.input_tokens;
      attrs.cache_read_tokens = this.usage.cache_read_input_tokens;
      attrs.cache_write_tokens = this.usage.cache_creation_input_tokens;
      attrs.output_tokens = this.usage.output_tokens;
    }
    if (this.cacheRounds !== '') attrs.cache_rounds = this.cacheRounds;
    logger.log('info', 'companion turn completed', attrs);
  }
}
