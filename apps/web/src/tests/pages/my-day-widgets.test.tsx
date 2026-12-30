import { act, renderHook, waitFor } from '@testing-library/react';
import { beforeEach, expect, it, vi } from 'vitest';
import { useMyDayWidgets, WIDGET_CATALOG } from '../../productivity/use-my-day-widgets';

const client = {
  cache: { peek: () => undefined },
  query: vi.fn(() => Promise.resolve({ settings: { 'myDay.widgets': ['tasks'] }, revision: 1 })),
  execute: vi.fn<() => Promise<void>>(),
};
vi.mock('@nix/web-platform/api/api-client-provider', () => ({ useApiClient: () => client }));

beforeEach(() => {
  client.query.mockClear();
  client.execute.mockReset();
  client.execute.mockResolvedValue(undefined);
});

it('skips the retired automation widget in older layouts without rewriting preferences', async () => {
  client.query.mockResolvedValueOnce({
    settings: { 'myDay.widgets': ['reminders', 'automations', 'schedule'] },
    revision: 2,
  });
  const { result } = renderHook(useMyDayWidgets);
  await waitFor(() => {
    expect(result.current.status).toBe('ready');
  });
  expect(result.current.widgets).toEqual(['reminders', 'schedule']);
  expect(WIDGET_CATALOG).not.toContain('automations');
  expect(client.execute).not.toHaveBeenCalled();
});

it('keeps both changes when an undo arrives before the current layout save finishes', async () => {
  let finishFirst: () => void = () => undefined;
  client.execute.mockImplementationOnce(
    () =>
      new Promise<void>((resolve) => {
        finishFirst = resolve;
      }),
  );
  client.execute.mockResolvedValue(undefined);
  const { result } = renderHook(useMyDayWidgets);
  await waitFor(() => {
    expect(result.current.status).toBe('ready');
  });
  let added: Promise<boolean> = Promise.resolve(false);
  let removed: Promise<boolean> = Promise.resolve(false);
  act(() => {
    added = result.current.save((widgets) => [...widgets, 'habits']);
    removed = result.current.save((widgets) => widgets.filter((widget) => widget !== 'tasks'));
  });
  await waitFor(() => {
    expect(client.execute).toHaveBeenCalledOnce();
  });
  await act(async () => {
    finishFirst();
    await added;
    await removed;
  });
  expect(await added).toBe(true);
  expect(await removed).toBe(true);
  expect(result.current.widgets).toEqual(['habits']);
  expect(client.execute).toHaveBeenCalledTimes(2);
});

it('rolls back a refused size and still saves a queued reorder', async () => {
  client.execute.mockRejectedValueOnce(new Error('Layout could not be saved.'));
  const { result } = renderHook(useMyDayWidgets);
  await waitFor(() => {
    expect(result.current.status).toBe('ready');
  });
  let resized: Promise<boolean> = Promise.resolve(true);
  let reordered: Promise<boolean> = Promise.resolve(false);
  act(() => {
    resized = result.current.saveSizes(() => ({ tasks: { columns: 2, height: 96 } }));
    reordered = result.current.save(() => ['habits', 'tasks']);
  });
  await act(async () => {
    await resized;
    await reordered;
  });
  expect(await resized).toBe(false);
  expect(await reordered).toBe(true);
  expect(result.current.sizes).toEqual({});
  expect(result.current.widgets).toEqual(['habits', 'tasks']);
});
