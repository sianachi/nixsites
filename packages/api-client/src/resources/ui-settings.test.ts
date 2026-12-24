import { describe, expect, it } from 'vitest';

import { uiSettingsPatchSchema, uiSettingsResponseSchema } from '../schemas/ui-settings.js';
import { patchSettings, settings } from './ui-settings.js';

describe('the ui-settings resource', () => {
  it('settings is a GET of the caller-scoped path', () => {
    expect(settings()).toMatchObject({ kind: 'query', path: '/api/v1/me/ui-settings' });
  });

  it('patchSettings is a PATCH whose body wraps the patch, null deleting a key', () => {
    const patch = {
      'shell.layout': { preset: 'workspace', overrides: { advanced: true } },
      'graph.openMode': null,
    } as const;
    expect(patchSettings(patch)).toMatchObject({
      kind: 'command',
      method: 'PATCH',
      path: '/api/v1/me/ui-settings',
      body: { settings: patch },
    });
  });
});

describe('the ui-settings schemas', () => {
  it.each([
    { stored: ['daily', 'templates', 'queries', 'chats'], expected: { daily: true, chats: true } },
    {
      stored: { daily: false, templates: true, queries: false, chats: true },
      expected: { daily: false, chats: true },
    },
  ])(
    'keeps current sidebar choices when reading old settings ($stored)',
    ({ stored, expected }) => {
      const parsed = uiSettingsResponseSchema.parse({
        settings: { 'shell.sidebarHidden': stored, 'editor.pageGuides': true },
        revision: 12,
      });
      expect(parsed.settings).toEqual({
        'shell.sidebarHidden': expected,
        'editor.pageGuides': true,
      });
      expect(uiSettingsPatchSchema.safeParse({ 'shell.sidebarHidden': stored }).success).toBe(
        false,
      );
      expect(uiSettingsPatchSchema.parse(parsed.settings)).toEqual(parsed.settings);
    },
  );

  it('accept the allow-listed keys with their value types and drop unknown stored keys', () => {
    const parsed = uiSettingsResponseSchema.parse({
      settings: { 'editor.pageGuides': false, 'graph.openMode': 'beside', future: 1 },
      revision: 4,
    });
    expect(parsed.settings).toEqual({ 'editor.pageGuides': false, 'graph.openMode': 'beside' });
  });

  it('refuse a wrong type or an unknown option in a patch, and allow null', () => {
    expect(uiSettingsPatchSchema.safeParse({ 'editor.pageGuides': 'yes' }).success).toBe(false);
    expect(uiSettingsPatchSchema.safeParse({ 'editor.keyboardMode': 'nano' }).success).toBe(false);
    expect(uiSettingsPatchSchema.safeParse({ 'editor.keyboardMode': null }).success).toBe(true);
  });

  it('takes the title suggestion switch as a boolean or null', () => {
    expect(uiSettingsPatchSchema.safeParse({ 'editor.titleSuggestions': false }).success).toBe(
      true,
    );
    expect(uiSettingsPatchSchema.safeParse({ 'editor.titleSuggestions': null }).success).toBe(true);
    expect(uiSettingsPatchSchema.safeParse({ 'editor.titleSuggestions': 'off' }).success).toBe(
      false,
    );
    expect(
      uiSettingsResponseSchema.parse({
        settings: { 'editor.titleSuggestions': false },
        revision: 1,
      }).settings,
    ).toEqual({ 'editor.titleSuggestions': false });
  });

  it('validates the complete layout when saving or reading it', () => {
    const layout = { preset: 'essentials', overrides: { view: true } };
    const settings = { 'shell.layout': layout };
    expect(uiSettingsPatchSchema.parse(settings)).toEqual(settings);
    expect(uiSettingsResponseSchema.parse({ settings, revision: 2 }).settings).toEqual(settings);
    expect(uiSettingsPatchSchema.parse({ 'shell.layout': null })).toEqual({ 'shell.layout': null });
    expect(() =>
      uiSettingsPatchSchema.parse({ 'shell.layout': { ...layout, overrides: { unknown: true } } }),
    ).toThrow();
  });

  it('keeps widget order, permits an empty dashboard and rejects duplicate or unknown widgets', () => {
    expect(uiSettingsPatchSchema.parse({ 'myDay.widgets': ['habits', 'tasks'] })).toEqual({
      'myDay.widgets': ['habits', 'tasks'],
    });
    const catalog = [
      'tasks',
      'habits',
      'schedule',
      'daily-note',
      'capture',
      'focus',
      'upcoming',
      'bookmarks',
      'recent',
    ];
    expect(uiSettingsPatchSchema.parse({ 'myDay.widgets': catalog })).toEqual({
      'myDay.widgets': catalog,
    });
    expect(
      uiSettingsResponseSchema.parse({ settings: { 'myDay.widgets': catalog }, revision: 3 })
        .settings['myDay.widgets'],
    ).toEqual(catalog);
    expect(uiSettingsPatchSchema.safeParse({ 'myDay.widgets': [] }).success).toBe(true);
    expect(uiSettingsPatchSchema.safeParse({ 'myDay.widgets': ['habits', 'habits'] }).success).toBe(
      false,
    );
    expect(uiSettingsPatchSchema.safeParse({ 'myDay.widgets': ['iframe'] }).success).toBe(false);
  });
  it('accepts the added widget ids and the two widget choices, and refuses malformed ones', () => {
    const ids = ['next-meeting', 'week', 'pet-spend', 'saved-view', 'countdown'];
    expect(uiSettingsPatchSchema.safeParse({ 'myDay.widgets': ids }).success).toBe(true);
    const choice = {
      'saved-view': { itemId: 'a1111111-1111-4111-8111-111111111111' },
      countdown: { title: 'Launch', date: '2027-01-31' },
    };
    expect(uiSettingsPatchSchema.parse({ 'myDay.widgetConfig': choice })).toEqual({
      'myDay.widgetConfig': choice,
    });
    expect(
      uiSettingsPatchSchema.safeParse({
        'myDay.widgetConfig': { countdown: { title: '', date: 'x' } },
      }).success,
    ).toBe(false);
  });
  it('preserves widget sizes and refuses invalid names and dimensions', () => {
    const sizes = { tasks: { columns: 2, height: 96 }, focus: { columns: 1, height: 0 } };
    expect(uiSettingsPatchSchema.parse({ 'myDay.widgetSizes': sizes })).toEqual({
      'myDay.widgetSizes': sizes,
    });
    expect(
      uiSettingsResponseSchema.parse({ settings: { 'myDay.widgetSizes': sizes }, revision: 1 })
        .settings['myDay.widgetSizes'],
    ).toEqual(sizes);
    for (const invalid of [
      [],
      { unknown: { columns: 1, height: 0 } },
      { tasks: { columns: 3, height: 0 } },
      { tasks: { columns: 1, height: 63 } },
      { tasks: { columns: 1, height: 248 } },
      { tasks: { columns: 1, height: 65 } },
      { tasks: { columns: 1, height: 0, extra: true } },
    ])
      expect(uiSettingsPatchSchema.safeParse({ 'myDay.widgetSizes': invalid }).success).toBe(false);
  });
});
