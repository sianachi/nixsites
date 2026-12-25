import {
  uiSettings,
  pets,
  workspaceLayoutSchema,
  sidebarDestinationSchema,
  type WorkspaceLayout,
  type UiSettingsPatch,
  type SidebarDestination,
  type SidebarOverrides,
} from '@nix/api-client';
import { useTheme, type ThemeSelection, type Theme } from '@nix/web-foundation/theme/use-theme';
import { browserStorage } from '@nix/web-foundation/lib/browser-storage';
import { publishNotice } from '@nix/web-foundation/lib/notices';
import { writeStored } from '@nix/web-foundation/lib/stored-setting';
import { useOptionalApiClient } from '@nix/web-platform/api/api-client-provider';
import { readAccountSetting } from '@nix/web-platform/api/account-settings';
import { useUndo } from '@nix/ui';
import { useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import { DemoProjectContext } from '../demo/demo-context';
import type { AiChange } from './ai-preferences';
import { PreferencesDialog } from './preferences-dialog';
import { WorkspaceTour } from './workspace-tour';

export type PreferenceSection = 'theme' | 'sidebar' | 'tools' | 'ai';
type Setting = keyof WorkspaceLayout['overrides'];
const settingKeys = ['explorer', 'navigation', 'status', 'view', 'insert', 'advanced'] as const;
const tools = ['status', 'view', 'insert', 'advanced'] as const;
export type Tool = (typeof tools)[number];

// Existing account settings keep their original defaults. New choices are individual overrides.
type Preset = WorkspaceLayout['preset'];
const DEFAULT_LAYOUT: WorkspaceLayout = { preset: 'workspace', overrides: {} };
// What someone who saved a sidebar choice before layouts existed was looking at.
const LEGACY_LAYOUT: WorkspaceLayout = { preset: 'full', overrides: {} };

function readLayout(key: string | null): WorkspaceLayout | null {
  if (key === null) return null;
  try {
    const raw = browserStorage()?.getItem(key);
    return raw ? (workspaceLayoutSchema.safeParse(JSON.parse(raw)).data ?? null) : null;
  } catch {
    return null;
  }
}

function defaultVisible(preset: Preset, setting: Setting): boolean {
  return (
    preset === 'full' || (preset === 'workspace' && setting !== 'advanced' && setting !== 'status')
  );
}

function visible(layout: WorkspaceLayout, setting: Setting): boolean {
  return layout.overrides[setting] ?? defaultVisible(layout.preset, setting);
}

function sameLayout(left: WorkspaceLayout | null, right: WorkspaceLayout | null): boolean {
  return (
    left === right ||
    (left !== null &&
      right !== null &&
      left.preset === right.preset &&
      settingKeys.every((setting) => left.overrides[setting] === right.overrides[setting]))
  );
}

// What the Workspace layout's sidebar shows until the person adds more in Preferences > Sidebar.
const workspaceDestinations = new Set<SidebarDestination>(['my-day', 'daily', 'bookmarks']);

function hiddenByDefault(preset: Preset, id: SidebarDestination): boolean {
  return preset === 'essentials' || (preset === 'workspace' && !workspaceDestinations.has(id));
}

function sameDestinations(left: SidebarOverrides, right: SidebarOverrides): boolean {
  return sidebarDestinationSchema.options.every((id) => left[id] === right[id]);
}

function promptKey(key: string): string {
  return `${key}.preferences-seen`;
}

function hasSeenPrompt(key: string): boolean {
  try {
    return browserStorage()?.getItem(promptKey(key)) === '1';
  } catch {
    return false;
  }
}

type PreferencesPatch = Pick<UiSettingsPatch, 'shell.layout' | 'shell.sidebarHidden'>;

export interface PreferencesPreview {
  readonly replayTour: () => void;
  readonly touring: boolean;
  readonly demoTourPaused: boolean;
  readonly setTrigger: (button: HTMLButtonElement | null) => void;
  readonly section: PreferenceSection;
  readonly selectSection: (section: PreferenceSection) => void;
  readonly setTool: (tool: Tool, enabled: boolean) => void;
  readonly restoreSidebar: () => void;
  readonly resetTools: (shown: readonly Tool[]) => void;
  readonly active: boolean;
  readonly welcome: boolean;
  readonly theme: ThemeSelection & Pick<Theme, 'ground'>;
  readonly setThemeDraft: (next: ThemeSelection) => void;
  readonly hiddenDestinations: readonly SidebarDestination[];
  readonly toggleDestination: (id: SidebarDestination) => void;
  readonly canResetSidebar: boolean;
  readonly resetSidebar: () => void;
  readonly draft: WorkspaceLayout | null;
  readonly changed: boolean;
  readonly saving: boolean;
  readonly saveFailed: boolean;
  readonly visible: (setting: Setting) => boolean;
  readonly explorer: boolean;
  readonly toggleExplorer: () => void;
  readonly open: (section?: PreferenceSection) => void;
  readonly cancel: () => void;
  readonly apply: (close: () => void, aiChange?: AiChange) => Promise<void>;
}

interface LayoutSession {
  readonly section: PreferenceSection;
  readonly key: string | null;
  readonly applied: WorkspaceLayout | null;
  readonly hidden: SidebarOverrides;
  readonly draftHidden: SidebarOverrides | null;
  readonly welcome: boolean;
  readonly touring: boolean;
  readonly draft: WorkspaceLayout | 'open' | null;
  readonly revision: number;
  readonly explorerPeek: boolean | null;
  readonly saving: boolean;
  readonly saveFailed: boolean;
}

function startSession(key: string | null): LayoutSession {
  return {
    key,
    section: 'theme',
    applied: readLayout(key),
    hidden: {},
    draftHidden: null,
    welcome: false,
    touring: false,
    draft: null,
    revision: -1,
    explorerPeek: null,
    saving: false,
    saveFailed: false,
  };
}

export function useZenLayoutPreview(subject: string | null): PreferencesPreview {
  const project = useContext(DemoProjectContext);
  const demo = project !== null;
  const key = subject === null ? null : `nix.layout.${subject}`;
  const trigger = useRef<HTMLButtonElement>(null);
  const client = useOptionalApiClient();
  const [session, setSession] = useState(() => startSession(key));
  const connection = useRef<{ signal: AbortSignal; pending: boolean } | null>(null);
  const undo = useUndo();
  const [themeDraft, setThemeDraft] = useState<ThemeSelection | null>(null);
  const theme = useTheme(themeDraft);
  const prompted = useRef<string | null>(null);
  let currentSession = session;
  if (session.key !== key) {
    currentSession = startSession(key);
    setSession(currentSession);
    setThemeDraft(null);
  }
  const { applied, hidden, welcome, explorerPeek, saving, saveFailed } = currentSession;

  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    connection.current = { signal, pending: false };
    const refresh = (event?: Event): void => {
      if (client === null || key === null) return;
      void readAccountSetting(client, uiSettings.settings(), signal, event === undefined).then(
        ({ settings: saved, revision }) => {
          if (signal.aborted) return;
          const layout = saved['shell.layout'] ?? null;
          // The demo's in-memory settings last exactly one visit. A reload (including Reset
          // demo) restores the original note and its walkthrough, even on a familiar browser.
          const seen = saved['shell.preferencesSeen'] === true || (!demo && hasSeenPrompt(key));
          setSession((value) => {
            if (value.key !== key || value.revision >= revision) return value;
            const firstPrompt =
              value.revision < 0 &&
              (demo || value.applied === null) &&
              value.draft === null &&
              layout === null &&
              !seen;
            return {
              ...value,
              applied: layout,
              hidden: saved['shell.sidebarHidden'] ?? {},
              explorerPeek: sameLayout(value.applied, layout) ? value.explorerPeek : null,
              revision,
              welcome: value.welcome || firstPrompt,
            };
          });
        },
        () => {
          // Keep the cached layout when Core is unreachable.
        },
      );
    };
    refresh();
    window.addEventListener('focus', refresh);
    window.addEventListener('online', refresh);
    return () => {
      if (connection.current?.pending === true) {
        setSession((value) => (value.key === key ? { ...value, saving: false } : value));
      }
      controller.abort();
      connection.current = null;
      window.removeEventListener('focus', refresh);
      window.removeEventListener('online', refresh);
    };
  }, [client, demo, key]);

  useEffect(() => {
    if (key !== null) writeStored(key, applied === null ? null : JSON.stringify(applied));
  }, [key, applied]);

  useEffect(() => {
    if (!welcome || key === null || client === null || prompted.current === key) return;
    prompted.current = key;
    if (!demo) writeStored(promptKey(key), '1');
    const signal = connection.current?.signal;
    void client
      .execute(uiSettings.patchSettings({ 'shell.preferencesSeen': true }), { signal })
      .catch(() => {
        // This browser already remembers the prompt if Core is temporarily unavailable.
      });
  }, [client, demo, key, welcome]);

  // Nobody has chosen yet: the app opens on the Workspace layout, and the rest is opt-in.
  const baseline = applied ?? (Object.keys(hidden).length > 0 ? LEGACY_LAYOUT : DEFAULT_LAYOUT);
  const draft = currentSession.draft === 'open' ? baseline : currentSession.draft;
  // Customize Nix is a detour from the demo welcome, including when replayed from the profile.
  const demoTourPaused = demo && draft !== null && (welcome || currentSession.touring);
  const layoutChanged = draft !== null && !sameLayout(baseline, draft);
  const current = draft ?? baseline;
  const sidebarOverrides = currentSession.draftHidden ?? hidden;
  const hiddenDestinations = sidebarDestinationSchema.options.filter(
    (id) =>
      current.preset === 'essentials' ||
      (sidebarOverrides[id] ?? hiddenByDefault(current.preset, id)),
  );
  const sidebarChanged = !sameDestinations(hidden, sidebarOverrides);
  const themeChanged =
    themeDraft !== null && (themeDraft.mode !== theme.mode || themeDraft.palette !== theme.palette);
  const changed = layoutChanged || sidebarChanged || themeChanged;

  async function save(next: PreferencesPatch, expected?: PreferencesPatch) {
    const scope = connection.current;
    if (scope === null || scope.pending) return null;
    scope.pending = true;
    const update = (updateSession: (value: LayoutSession) => LayoutSession): void => {
      if (!scope.signal.aborted) {
        setSession((value) => (value.key === key ? updateSession(value) : value));
      }
    };
    update((value) => ({ ...value, saving: true, saveFailed: false }));
    try {
      let previousLayout = applied;
      let previousHidden = hidden;
      if (client !== null && key !== null) {
        const options = { signal: scope.signal, forceRefresh: true };
        const before = await client.query(uiSettings.settings(), options);
        previousLayout = before.settings['shell.layout'] ?? null;
        previousHidden = before.settings['shell.sidebarHidden'] ?? {};
        const expectedLayout = expected?.['shell.layout'];
        const expectedHidden = expected?.['shell.sidebarHidden'];
        if (
          (expectedLayout !== undefined && !sameLayout(previousLayout, expectedLayout)) ||
          (expectedHidden !== undefined && !sameDestinations(previousHidden, expectedHidden ?? {}))
        ) {
          update((value) =>
            value.revision > before.revision
              ? value
              : {
                  ...value,
                  applied: previousLayout,
                  hidden: previousHidden,
                  revision: before.revision,
                  explorerPeek: sameLayout(value.applied, previousLayout)
                    ? value.explorerPeek
                    : null,
                },
          );
          if (!scope.signal.aborted) {
            publishNotice({
              key: 'preferences-undo',
              message:
                expectedLayout === undefined
                  ? 'Your saved sidebar has already changed.'
                  : 'Your saved layout has already changed.',
            });
          }
          return null;
        }
        const saved = await client.execute(uiSettings.patchSettings(next), options);
        const savedLayout = saved.settings['shell.layout'] ?? null;
        update((value) =>
          value.revision > saved.revision
            ? value
            : {
                ...value,
                applied: savedLayout,
                hidden: saved.settings['shell.sidebarHidden'] ?? {},
                revision: saved.revision,
                explorerPeek: sameLayout(value.applied, savedLayout) ? value.explorerPeek : null,
              },
        );
      } else {
        update((value) => ({
          ...value,
          applied: next['shell.layout'] === undefined ? value.applied : next['shell.layout'],
          hidden:
            next['shell.sidebarHidden'] === undefined
              ? value.hidden
              : (next['shell.sidebarHidden'] ?? {}),
          explorerPeek: next['shell.layout'] === undefined ? value.explorerPeek : null,
        }));
      }
      const previous: PreferencesPatch = {
        ...(next['shell.layout'] === undefined ? {} : { 'shell.layout': previousLayout }),
        ...(next['shell.sidebarHidden'] === undefined
          ? {}
          : {
              'shell.sidebarHidden':
                Object.keys(previousHidden).length === 0 ? null : previousHidden,
            }),
      };
      return scope.signal.aborted ? null : { previous };
    } catch {
      if (expected === undefined) {
        update((value) => ({ ...value, saveFailed: true }));
      } else if (!scope.signal.aborted) {
        publishNotice({
          key: 'preferences-undo',
          message: 'Could not restore your previous preferences.',
          action: {
            label: 'Retry',
            onAction: () => {
              if (connection.current === scope) void save(next, expected);
            },
          },
        });
      }
      return null;
    } finally {
      scope.pending = false;
      update((value) => ({ ...value, saving: false }));
    }
  }

  return {
    // Always on: with nothing chosen the default layout above is the one in force.
    active: true,
    setTrigger(button) {
      trigger.current = button;
    },
    welcome,
    touring: currentSession.touring,
    demoTourPaused,
    replayTour() {
      // Leave the previous step so a replay starts from the tasks as they are now.
      if (project?.mode === 'tour') {
        project.setMode('simple');
      }
      setSession((value) => ({ ...value, touring: true }));
    },
    theme: {
      mode: themeDraft === null ? theme.mode : themeDraft.mode,
      palette: themeDraft?.palette ?? theme.palette,
      ground: theme.ground,
    },
    setThemeDraft,
    hiddenDestinations,
    toggleDestination(id) {
      setSession((value) => {
        const { [id]: previous, ...rest } = value.draftHidden ?? value.hidden;
        const defaultHidden = hiddenByDefault(current.preset, id);
        const next = !(previous ?? defaultHidden);
        return { ...value, draftHidden: next === defaultHidden ? rest : { ...rest, [id]: next } };
      });
    },
    canResetSidebar: Object.keys(sidebarOverrides).length > 0,
    resetSidebar() {
      setSession((value) => ({ ...value, draftHidden: {} }));
    },
    draft,
    section: currentSession.section,
    selectSection(section) {
      setSession((value) => ({ ...value, section }));
    },
    setTool(tool, enabled) {
      const { [tool]: previous, ...rest } = current.overrides;
      if (previous === enabled) return;
      const overrides =
        enabled === defaultVisible(current.preset, tool) ? rest : { ...rest, [tool]: enabled };
      setSession((value) => ({ ...value, draft: { ...current, overrides } }));
    },
    resetTools(shown) {
      const reset = new Set<Setting>(shown);
      const overrides: WorkspaceLayout['overrides'] = {};
      for (const key of settingKeys) {
        const value = current.overrides[key];
        if (value !== undefined && !reset.has(key)) overrides[key] = value;
      }
      setSession((value) => ({ ...value, draft: { ...current, overrides } }));
    },
    restoreSidebar() {
      if (current.preset !== 'essentials') {
        const overrides = { ...current.overrides };
        delete overrides.navigation;
        setSession((value) => ({ ...value, draft: { ...current, overrides } }));
        return;
      }
      // An older minimal preset can hide every link. Restore the joined sidebar only on
      // request and carry over the actual editor and status choices from that preset.
      const overrides: WorkspaceLayout['overrides'] = {};
      for (const tool of tools) {
        const enabled = visible(current, tool);
        if (enabled !== visible(DEFAULT_LAYOUT, tool)) overrides[tool] = enabled;
      }
      setSession((value) => ({
        ...value,
        draft: { ...DEFAULT_LAYOUT, overrides },
      }));
    },
    changed,
    saving,
    saveFailed,
    visible: (setting) => visible(current, setting),
    explorer: (layoutChanged ? null : explorerPeek) ?? visible(current, 'explorer'),
    toggleExplorer() {
      if (connection.current?.pending === true) return;
      setSession((value) => {
        if (draft !== null) {
          return {
            ...value,
            draft: {
              ...draft,
              overrides: {
                ...draft.overrides,
                explorer: !(
                  (layoutChanged ? null : value.explorerPeek) ?? visible(draft, 'explorer')
                ),
              },
            },
          };
        }
        return { ...value, explorerPeek: !(value.explorerPeek ?? visible(current, 'explorer')) };
      });
    },
    open(section = 'sidebar') {
      if (connection.current?.pending === true) return;
      setSession((value) => ({ ...value, draft: 'open', section }));
    },
    cancel() {
      if (connection.current?.pending === true) return;
      setThemeDraft(null);
      setSession((value) => ({
        ...value,
        draft: null,
        draftHidden: null,
        welcome: demoTourPaused && value.welcome,
        touring: demoTourPaused && value.touring,
        saveFailed: false,
      }));
      if (!welcome && !demoTourPaused) trigger.current?.focus({ preventScroll: true });
    },
    async apply(close, aiChange) {
      if (draft === null) return;
      if (!changed && !aiChange?.restore) {
        if (aiChange?.keySaved) undo.notify('Provider key saved');
        close();
        return;
      }
      const scope = connection.current;
      const next: PreferencesPatch = {
        // A sidebar choice is saved with the layout it was made on, so a later default cannot move it.
        ...(layoutChanged || (sidebarChanged && applied === null) ? { 'shell.layout': draft } : {}),
        ...(sidebarChanged
          ? {
              'shell.sidebarHidden':
                Object.keys(sidebarOverrides).length === 0 ? null : sidebarOverrides,
            }
          : {}),
      };
      const accountChanged = layoutChanged || sidebarChanged;
      const result = accountChanged ? await save(next) : { previous: {} };
      if (connection.current !== scope) return;
      if (result !== null) {
        if (themeChanged) theme.setTheme(themeDraft.mode, themeDraft.palette);
        close();
      } else if (!aiChange?.restore) return;

      // Only the confirmed AI revision can be restored. Provider keys are shared across pets.
      const label = result !== null && changed ? 'Preferences applied' : 'AI settings saved';
      undo.push(aiChange?.keySaved ? label + '. Undo keeps the API key.' : label, async () => {
        if (connection.current !== scope) return;
        if (result && accountChanged) await save(result.previous, next);
        if (result && themeChanged) theme.setTheme(theme.mode, theme.palette);
        if (client && aiChange?.restore && scope && connection.current === scope) {
          const { revision, previous } = aiChange.restore;
          try {
            await client.execute(pets.saveSettings(revision, previous), { signal: scope.signal });
            if (!scope.signal.aborted) window.dispatchEvent(new Event('nix-pet-settings-changed'));
          } catch {
            if (!scope.signal.aborted)
              undo.notify('Could not undo AI settings. Check your current preferences.');
          }
        }
      });
    },
  };
}

export interface ZenLayoutPreferences {
  readonly preview: PreferencesPreview;
  readonly narrow: boolean;
  readonly showPet?: boolean | undefined;
}

export function ZenLayoutPreview({ preview, narrow, showPet }: ZenLayoutPreferences): ReactNode {
  if (preview.draft === null && (preview.welcome || preview.touring)) {
    return (
      <WorkspaceTour
        replay={preview.touring}
        onClose={preview.cancel}
        onCustomize={() => {
          preview.open('theme');
        }}
      />
    );
  }
  if (preview.draft === null) return null;
  return (
    <PreferencesDialog
      preview={preview}
      narrow={narrow}
      showPet={showPet}
      onClose={preview.cancel}
    />
  );
}
