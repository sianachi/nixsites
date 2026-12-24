/** The caller's synced interface settings, as `GET/PATCH /api/v1/me/ui-settings` carry them. */

import { z } from 'zod';

export const workspaceLayoutSchema = z.strictObject({
  preset: z.enum(['essentials', 'workspace', 'full']),
  overrides: z.partialRecord(
    z.enum(['explorer', 'navigation', 'status', 'view', 'insert', 'advanced']),
    z.boolean(),
  ),
});

export type WorkspaceLayout = z.infer<typeof workspaceLayoutSchema>;

export const sidebarDestinationSchema = z.enum([
  'daily',
  'calendar',
  'habits',
  'my-day',
  'chats',
  'graph',
  'bookmarks',
  'workspaces',
  'attachments',
  'import',
  'pet',
]);
export type SidebarDestination = z.infer<typeof sidebarDestinationSchema>;
export type SidebarOverrides = Partial<Record<SidebarDestination, boolean>>;
// The earlier picker saved only hidden entries. Read them as explicit hides.
const sidebarHiddenSchema = z.union([
  z.partialRecord(sidebarDestinationSchema, z.boolean()),
  z
    .array(sidebarDestinationSchema)
    .max(sidebarDestinationSchema.options.length)
    .transform((ids): SidebarOverrides => Object.fromEntries(ids.map((id) => [id, true]))),
]);

export const dayWidgetSchema = z.enum([
  'tasks',
  'habits',
  'schedule',
  'daily-note',
  'capture',
  'focus',
  'upcoming',
  'bookmarks',
  'recent',
  'next-meeting',
  'free-time',
  'week',
  'overdue',
  'assigned',
  'due-week',
  'reminders',
  'habit-streaks',
  'messages',
  'comments',
  'notifications',
  'pet-approvals',
  'pet-activity',
  'ask-pet',
  'pet-spend',
  'automations',
  'recent-files',
  'saved-view',
  'countdown',
]);
export const dayWidgetSizeSchema = z.strictObject({
  columns: z.union([z.literal(1), z.literal(2)]),
  height: z.union([z.literal(0), z.number().int().min(64).max(240).multipleOf(8)]),
});

/** What the two widgets that keep a choice remember: the saved view's item, the countdown's title and day. */
export const dayWidgetConfigSchema = z.strictObject({
  'saved-view': z.strictObject({ itemId: z.uuid() }).optional(),
  countdown: z.strictObject({ title: z.string().min(1).max(80), date: z.iso.date() }).optional(),
});

/** The allow-list the server enforces; a key outside it is refused with 422. */
const settingShapes = {
  'myDay.widgets': z
    .array(dayWidgetSchema)
    .max(dayWidgetSchema.options.length)
    .refine((widgets) => new Set(widgets).size === widgets.length, 'Widgets must be unique'),
  'myDay.widgetSizes': z.partialRecord(dayWidgetSchema, dayWidgetSizeSchema),
  'myDay.widgetConfig': dayWidgetConfigSchema,
  'editor.keyboardMode': z.enum(['standard', 'vim', 'emacs']),
  'editor.textWidth': z.enum(['reading', 'full']),
  'editor.pageGuides': z.boolean(),
  'editor.phraseSuggestions': z.boolean(),
  'editor.unlinkedMentionUnderline': z.boolean(),
  'editor.viewSuggestions': z.enum(['on', 'off']),
  'editor.choiceOrder': z.enum(['on', 'off']),
  'editor.titleSuggestions': z.boolean(),
  'dailyNotes.openTodayOnStart': z.boolean(),
  'sites.publishingEnabled': z.boolean(),
  'graph.openMode': z.enum(['page', 'dialog', 'beside', 'tab']),
  'shell.statusBar': z.boolean(),
  'shell.iconStrip': z.boolean(),
  'shell.layout': workspaceLayoutSchema,
  'shell.preferencesSeen': z.boolean(),
  'shell.sidebarHidden': sidebarHiddenSchema,
} as const;

/** Stored settings: a key the person never set is absent, and keys a newer server adds are dropped. */
const uiSettingsSchema = z
  .object({
    ...settingShapes,
    // Old clients saved the retired shortcuts in both array and map form. Keep the other choices
    // while reading an existing profile. Writes still accept only current destinations.
    'shell.sidebarHidden': z.preprocess((stored) => {
      if (Array.isArray(stored)) {
        const destinations: unknown[] = stored;
        return destinations.filter((id) => id !== 'templates' && id !== 'queries');
      }
      if (
        stored !== null &&
        typeof stored === 'object' &&
        ('templates' in stored || 'queries' in stored)
      ) {
        return Object.fromEntries(
          Object.entries(stored).filter(([key]) => key !== 'templates' && key !== 'queries'),
        );
      }
      return stored;
    }, sidebarHiddenSchema),
  })
  .partial();

/** A patch: a value sets the key, `null` deletes it, an absent key is left alone. */
export const uiSettingsPatchSchema = z.object({
  'myDay.widgets': settingShapes['myDay.widgets'].nullable().optional(),
  'myDay.widgetSizes': settingShapes['myDay.widgetSizes'].nullable().optional(),
  'myDay.widgetConfig': settingShapes['myDay.widgetConfig'].nullable().optional(),
  'editor.keyboardMode': settingShapes['editor.keyboardMode'].nullable().optional(),
  'editor.textWidth': settingShapes['editor.textWidth'].nullable().optional(),
  'editor.pageGuides': settingShapes['editor.pageGuides'].nullable().optional(),
  'editor.phraseSuggestions': settingShapes['editor.phraseSuggestions'].nullable().optional(),
  'editor.unlinkedMentionUnderline': settingShapes['editor.unlinkedMentionUnderline']
    .nullable()
    .optional(),
  'editor.viewSuggestions': settingShapes['editor.viewSuggestions'].nullable().optional(),
  'editor.choiceOrder': settingShapes['editor.choiceOrder'].nullable().optional(),
  'editor.titleSuggestions': settingShapes['editor.titleSuggestions'].nullable().optional(),
  'dailyNotes.openTodayOnStart': settingShapes['dailyNotes.openTodayOnStart'].nullable().optional(),
  'sites.publishingEnabled': settingShapes['sites.publishingEnabled'].nullable().optional(),
  'graph.openMode': settingShapes['graph.openMode'].nullable().optional(),
  'shell.statusBar': settingShapes['shell.statusBar'].nullable().optional(),
  'shell.iconStrip': settingShapes['shell.iconStrip'].nullable().optional(),
  'shell.layout': settingShapes['shell.layout'].nullable().optional(),
  'shell.preferencesSeen': settingShapes['shell.preferencesSeen'].nullable().optional(),
  'shell.sidebarHidden': settingShapes['shell.sidebarHidden'].nullable().optional(),
});

export const uiSettingsResponseSchema = z.object({
  settings: uiSettingsSchema,
  revision: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER),
});

export type UiSettings = z.infer<typeof uiSettingsSchema>;
export type UiSettingsPatch = z.infer<typeof uiSettingsPatchSchema>;
export type UiSettingsResponse = z.infer<typeof uiSettingsResponseSchema>;
