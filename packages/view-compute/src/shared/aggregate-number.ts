// Core sums decimal values in Postgres and rounds the result to six places, halfway away from
// zero. Add each JSON number at its own decimal scale so cancellation cannot lose smaller rows.
export function aggregateMicros(values: readonly number[], average = false): bigint | null {
  if (values.length === 0) return null;
  let coefficient = 0n;
  let scale = 0;
  for (const value of values) {
    const [mantissa = '', exponent] = String(value).split('e');
    const point = mantissa.indexOf('.');
    const places = (point < 0 ? 0 : mantissa.length - point - 1) - Number(exponent ?? 0);
    if (places > scale) {
      coefficient *= 10n ** BigInt(places - scale);
      scale = places;
    }
    coefficient += BigInt(mantissa.replace('.', '')) * 10n ** BigInt(scale - places);
  }

  const magnitude = coefficient < 0n ? -coefficient : coefficient;
  const denominator = 10n ** BigInt(scale);
  if (!average && magnitude > 10n ** 28n * denominator) return null;
  const divisor = average ? denominator * BigInt(values.length) : denominator;
  const rounded = (magnitude * 1_000_000n + divisor / 2n) / divisor;
  return coefficient < 0n ? -rounded : rounded;
}

// Convert only at the JSON boundary. Chart cell totals stay in integer millionths through folding.
export const microsNumber = (value: bigint | null): number | null =>
  value === null ? null : Number(`${String(value)}e-6`);
