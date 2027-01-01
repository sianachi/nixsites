const MAX_RESULT_TEXT = 16000;
/** Room kept for the note that says what was left out. */
const NOTE_ROOM = 500;

interface Omitted {
  records?: number;
  characters?: number;
}

// An undefined field serializes to nothing, which the typings do not say.
const size = (value: unknown): number => (JSON.stringify(value) as string | undefined)?.length ?? 0;

/** A copy of `value` that serializes within `budget` where it can be cut: whole records leave the
 * end of a list, and a long text is shortened inside its string. Numbers and keys are never cut. */
function cut(value: unknown, budget: number, omitted: Omitted): unknown {
  if (size(value) <= budget) return value;
  if (typeof value === 'string') {
    // Every character serializes to at least one, so dropping the overflow is always enough.
    const kept = value.slice(0, Math.max(0, value.length - (size(value) - budget)));
    omitted.characters = (omitted.characters ?? 0) + value.length - kept.length;
    return kept;
  }
  if (Array.isArray(value)) {
    const items: unknown[] = value;
    let used = 2;
    let keep = 0;
    while (keep < items.length && used + size(items[keep]) + 1 <= budget)
      used += size(items[keep++]) + 1;
    if (keep < items.length) omitted.records = (omitted.records ?? 0) + items.length - keep;
    return items.slice(0, keep);
  }
  if (typeof value !== 'object' || value === null) return value;
  const out: Record<string, unknown> = { ...value };
  const fields = Object.keys(out).map((key) => ({ key, length: size(out[key]) }));
  // Keys and separators stay fixed, so only the field being shortened changes the excess.
  let over = size(out) - budget;
  for (const { key, length } of fields.sort((a, b) => b.length - a.length)) {
    if (over <= 0) break;
    out[key] = cut(out[key], length - over, omitted);
    over -= length - size(out[key]);
  }
  return out;
}

/** The text of a tool result for the model: always whole JSON. A result over the budget is cut at a
 * record boundary and says what was left out and how to get it. */
export function boundedResultText(result: unknown, limit = MAX_RESULT_TEXT): string {
  const whole = JSON.stringify(result);
  if (whole.length <= limit) return whole;
  const omitted: Omitted = {};
  const fitted = cut(
    Array.isArray(result)
      ? { records: result }
      : typeof result === 'string'
        ? { text: result }
        : result,
    limit - NOTE_ROOM,
    omitted,
  );
  const hasNextSkip = typeof fitted === 'object' && fitted !== null && 'nextSkip' in fitted;
  const text = JSON.stringify({
    ...(fitted as Record<string, unknown>),
    truncated: true,
    omitted,
    hint: `This result was cut to fit; the omitted records and characters are unknown, not empty. To get them, ask for less at a time: a smaller page with skip, a narrower query, fewer fields or one record.${
      hasNextSkip && omitted.records !== undefined
        ? ' nextSkip was counted before the cut, so continue from the skip you sent plus the records shown here.'
        : ''
    }`,
  });
  return text.length <= limit
    ? text
    : JSON.stringify({
        truncated: true,
        hint: `The result is ${String(whole.length)} characters, too large to show, and none of it is included. Ask for less: a narrower query, fewer fields or one record.`,
      });
}
