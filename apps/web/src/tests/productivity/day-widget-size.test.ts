import { expect, it } from 'vitest';
import { tallerSize } from '../../productivity/day-widget-frame';

it('keeps a naturally short widget natural when asked to shorten it', () => {
  expect(tallerSize({ columns: 1, height: 0 }, 48, -1)).toEqual({ columns: 1, height: 0 });
});

it('keeps the minimum height when asked to shorten it again', () => {
  expect(tallerSize({ columns: 2, height: 64 }, 64, -1)).toEqual({ columns: 2, height: 64 });
});

it('can still enlarge a naturally short widget to a fixed height', () => {
  expect(tallerSize({ columns: 1, height: 0 }, 48, 1)).toEqual({ columns: 1, height: 64 });
});
