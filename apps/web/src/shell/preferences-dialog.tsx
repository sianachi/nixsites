import { Avatar, Button, Checkbox, Dialog, Icon, Segmented, Text, cn } from '@nix/ui';
import {
  ArrowLeft,
  ArrowRight,
  Check,
  ChevronDown,
  CircleCheck,
  FilePlus,
  House,
  Inbox,
  Monitor,
  Moon,
  PanelLeft,
  Plus,
  Settings,
  Sparkles,
  Sun,
  Trash2,
} from 'lucide-react';
import { useId, useRef, type ReactNode } from 'react';

import { useOptionalApiClient } from '@nix/web-platform/api/api-client-provider';
import { PetAvatar } from '@nix/web-pets/pets/pet-avatar';
import { ThemePaletteSchema } from '@nix/web-foundation/theme/theme-store';
import { useOptionalWorkspace } from '@nix/web-workspaces/workspaces/workspace-context';
import { AiControls, useAiPreferences, type AiSetup } from './ai-preferences';
import { sidebarChoices } from './nav-rail';
import type { PreferencesPreview, Tool, ZenLayoutPreferences } from './zen-layout-preview';

type Choices = typeof sidebarChoices;

const modes = [
  { value: null, label: 'System', icon: Monitor },
  { value: 'light', label: 'Light', icon: Sun },
  { value: 'dark', label: 'Dark', icon: Moon },
] as const;

const tools = [
  {
    id: 'status',
    label: 'Status bar',
    detail: 'Show document details along the bottom on larger screens.',
  },
  {
    id: 'view',
    label: 'Collection controls',
    detail: 'Keep the tabs for switching views above a collection.',
  },
  {
    id: 'insert',
    label: 'Note insert tools',
    detail: 'Keep the toolbar for adding content to a note.',
  },
  {
    id: 'advanced',
    label: 'Advanced note tools',
    detail: 'Show Markdown and advanced editing controls.',
  },
] as const satisfies readonly { id: Tool; label: string; detail: string }[];

const optionStyle =
  'relative flex min-h-(--control-lg) min-w-0 cursor-pointer items-center gap-2 rounded-card border border-divider bg-surface-raised px-2 py-1.5 hover:bg-foreground/5 active:bg-foreground/10 has-checked:border-accent has-checked:bg-accent/10 has-checked:text-foreground has-focus-visible:outline-2 has-focus-visible:outline-offset-2 has-focus-visible:outline-accent has-disabled:cursor-default motion-safe:transition-colors';

/** The system option shows both grounds, independent of the current document theme. */
function ModeIllustration({
  mode,
  palette,
}: {
  readonly mode: PreferencesPreview['theme']['mode'];
  readonly palette: PreferencesPreview['theme']['palette'];
}): ReactNode {
  return (
    <span
      aria-hidden="true"
      className="flex h-12 w-full max-w-24 overflow-hidden rounded-md border border-divider"
    >
      {(mode === null ? ['light', 'dark'] : [mode]).map((ground) => (
        <span
          key={ground}
          data-theme-preview=""
          data-theme={ground}
          data-palette={palette === 'nix' ? undefined : palette}
          className="flex min-w-0 flex-1 flex-col justify-center gap-1 bg-background px-2"
        >
          <span className="h-1.5 w-2/3 rounded-full bg-foreground/60" />
          <span className="h-1 rounded-full bg-foreground/20" />
          <span className="h-1 w-3/4 rounded-full bg-foreground/20" />
          <span className="h-1.5 w-1/2 rounded-full bg-accent-fill" />
        </span>
      ))}
    </span>
  );
}

function Appearance({ preview }: { readonly preview: PreferencesPreview }): ReactNode {
  const group = useId();
  const { theme } = preview;
  return (
    <div className="flex flex-col gap-5">
      <fieldset className="min-w-0">
        <legend className="mb-2">
          <Text as="span" variant="bodySmall" className="font-semibold">
            Mode
          </Text>
        </legend>
        <div className="grid grid-cols-3 gap-2">
          {modes.map(({ value, label, icon }) => (
            <label
              key={label}
              className={cn(optionStyle, 'flex-col justify-center gap-2 px-2 py-2')}
            >
              <input
                type="radio"
                name={group + '-mode'}
                className="sr-only"
                checked={theme.mode === value}
                onChange={() => {
                  preview.setThemeDraft({ mode: value, palette: theme.palette });
                }}
              />
              <ModeIllustration mode={value} palette={theme.palette} />
              <span className="flex items-center gap-1.5">
                <Icon icon={icon} size="sm" />
                <Text as="span" variant="bodySmall" className="font-medium">
                  {label}
                </Text>
              </span>
              {theme.mode === value ? (
                <span className="absolute top-1 right-1 grid size-5 place-items-center rounded-full bg-accent-fill text-background">
                  <Icon icon={Check} size="sm" />
                </span>
              ) : null}
            </label>
          ))}
        </div>
      </fieldset>
      <fieldset className="min-w-0">
        <legend className="mb-2">
          <Text as="span" variant="bodySmall" className="font-semibold">
            Accent color
          </Text>
        </legend>
        <div className="grid grid-cols-2 gap-2">
          {ThemePaletteSchema.options.map((palette) => (
            <label key={palette} className={cn(optionStyle, 'px-3')}>
              <input
                type="radio"
                name={group + '-color'}
                className="sr-only"
                checked={theme.palette === palette}
                onChange={() => {
                  preview.setThemeDraft({ mode: theme.mode, palette });
                }}
              />
              <span
                aria-hidden="true"
                data-theme-preview=""
                data-theme={theme.ground}
                data-palette={palette === 'nix' ? undefined : palette}
                className="flex h-6 w-9 shrink-0 items-center overflow-hidden rounded-full border border-accent/20 bg-accent/15"
              >
                <span className="h-full w-1/2 rounded-r-full bg-accent" />
                <span className="h-full w-1/4 bg-accent/50" />
              </span>
              <Text as="span" variant="bodySmall" className="min-w-0 font-medium">
                {palette.charAt(0).toUpperCase() + palette.slice(1)}
              </Text>
              {theme.palette === palette ? (
                <Icon icon={Check} size="sm" className="ml-auto shrink-0 text-accent-text" />
              ) : null}
            </label>
          ))}
        </div>
      </fieldset>
    </div>
  );
}

function Shortcuts({
  preview,
  choices,
}: {
  readonly preview: PreferencesPreview;
  readonly choices: Choices;
}): ReactNode {
  if (preview.draft?.preset === 'essentials' || !preview.visible('navigation')) {
    return (
      <div className="flex flex-col items-start gap-3">
        <Text as="p" variant="bodySmall">
          Your saved preferences hide the sidebar shortcuts. Restore them to choose which pages
          appear.
        </Text>
        <Button variant="secondary" onClick={preview.restoreSidebar}>
          Restore sidebar shortcuts
        </Button>
      </div>
    );
  }
  return (
    <>
      <div role="group" aria-label="Sidebar shortcuts" className="grid grid-cols-2 gap-1.5">
        {choices.map(({ id, label, icon }) =>
          id === null ? null : (
            <label key={id} className={cn(optionStyle, 'gap-1.5 py-0 pr-0')}>
              <Icon icon={icon} size="sm" className="hidden shrink-0 @xs:block" />
              <Text
                as="span"
                variant="bodySmall"
                className="min-w-0 flex-1 wrap-anywhere @max-xs:text-sm"
              >
                {label}
              </Text>
              <Checkbox
                aria-label={label}
                checked={!preview.hiddenDestinations.includes(id)}
                onChange={() => {
                  preview.toggleDestination(id);
                }}
              />
            </label>
          ),
        )}
      </div>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <Text variant="caption" tone="muted">
          Homebase, Inbox, Trash and Settings stay available.
        </Text>
        {preview.canResetSidebar ? (
          <Button variant="subtle" onClick={preview.resetSidebar}>
            Use defaults
          </Button>
        ) : null}
      </div>
    </>
  );
}

function Tools({ preview, narrow }: ZenLayoutPreferences): ReactNode {
  const group = useId();
  const shown = tools.filter(({ id }) => !narrow || id !== 'status');
  return (
    <div className="flex flex-col divide-y divide-divider">
      {shown.map(({ id, label, detail }) => (
        <label
          key={id}
          htmlFor={group + id}
          className="flex min-h-(--control-lg) cursor-pointer items-center justify-between gap-3 py-3"
        >
          <span className="flex flex-col gap-1">
            <Text as="span" variant="bodySmall" className="font-semibold">
              {label}
            </Text>
            <Text as="span" variant="note" tone="muted">
              {detail}
            </Text>
          </span>
          <Checkbox
            id={group + id}
            aria-label={label}
            checked={preview.visible(id)}
            onChange={(event) => {
              preview.setTool(id, event.currentTarget.checked);
            }}
          />
        </label>
      ))}
      {shown.some(({ id }) => preview.draft?.overrides[id] !== undefined) ? (
        <Button
          variant="subtle"
          className="mt-2 self-start"
          onClick={() => {
            preview.resetTools(shown.map(({ id }) => id));
          }}
        >
          Reset tools
        </Button>
      ) : null}
    </div>
  );
}
/** The example uses the active theme and visible destinations, without loading any workspace content. */
function PreviewPane({
  name,
  preview,
  choices,
  ai,
}: {
  readonly ai: AiSetup | undefined;
  readonly name: string;
  readonly preview: PreferencesPreview;
  readonly choices: Choices;
}): ReactNode {
  const sidebar = preview.section === 'sidebar';
  const editor = preview.section === 'tools';
  const selected = choices.filter(
    ({ id }) => id !== null && !preview.hiddenDestinations.includes(id),
  );
  return (
    <div
      aria-hidden="true"
      className={cn(
        'relative isolate flex min-w-0 shrink-0 flex-col items-center justify-center gap-3 overflow-hidden rounded-lg border border-accent/20 bg-linear-to-br from-accent/5 to-accent/15 p-5 md:p-6',
        sidebar || preview.section === 'ai'
          ? 'max-md:hidden'
          : editor
            ? 'max-md:h-72 max-md:p-3'
            : 'max-md:h-48 max-md:p-3',
      )}
    >
      <svg className="pointer-events-none absolute inset-0 -z-10 h-full w-full text-accent/25">
        <defs>
          <pattern id="preferences-dots" width="15" height="15" patternUnits="userSpaceOnUse">
            <circle cx="3" cy="3" r="1" fill="currentColor" />
          </pattern>
        </defs>
        <rect width="100%" height="100%" fill="url(#preferences-dots)" />
      </svg>
      <Text
        as="span"
        variant="note"
        className="hidden shrink-0 items-center gap-1.5 self-start rounded-full border border-accent/15 bg-surface-raised px-2 py-1 font-medium md:flex"
      >
        <span className="size-1.5 rounded-full bg-accent-fill" />
        Live preview
      </Text>
      {preview.section === 'ai' ? (
        <div className="flex min-w-0 flex-col items-center gap-3 text-center">
          <PetAvatar
            appearance={ai?.pet?.appearance ?? 'owl'}
            motion={ai?.settings?.enabled && ai.pet && !ai.stale ? ai.previews.motion : 'reduced'}
            size="preview"
          />
          <Text as="span" variant="h3" truncate className="max-w-full">
            {ai?.settings?.enabled ? ai.pet?.name : 'Your AI companion'}
          </Text>
          <Text variant="bodySmall" tone="muted" className="max-w-72">
            {ai?.settings?.enabled
              ? 'Ask questions, find notes or plan your day.'
              : 'You can turn on AI anytime in Preferences.'}
          </Text>
        </div>
      ) : (
        <div
          className={cn(
            'flex max-h-full w-full min-w-0 flex-col overflow-hidden rounded-card border border-divider bg-background shadow-md',
            sidebar && 'max-w-72 bg-surface',
          )}
        >
          <div className="flex min-w-0 shrink-0 items-center gap-2 border-b border-divider bg-surface px-3 py-2">
            <Avatar
              name={name}
              size="sm"
              className="rounded-md border-0 bg-accent-fill text-background"
            />
            <Text as="span" variant="bodySmall" truncate className="min-w-0 font-semibold">
              {name}
            </Text>
            <Icon icon={ChevronDown} size="sm" className="text-muted" />
            <Icon icon={PanelLeft} size="sm" className="ml-auto shrink-0 text-muted" />
          </div>
          {sidebar ? (
            <>
              <div className="min-h-0 space-y-0.5 overflow-hidden p-2">
                <div className="flex items-center gap-2 rounded-md bg-accent/15 px-2 py-1 text-accent-text">
                  <Icon icon={House} size="sm" />
                  <Text as="span" variant="bodySmall" className="font-medium">
                    Homebase
                  </Text>
                </div>
                {selected.map(({ id, icon, label }) => (
                  <div
                    key={id}
                    className={cn(
                      'flex min-w-0 items-center gap-2 px-2',
                      selected.length > 8 ? 'py-0' : 'py-1',
                    )}
                  >
                    <Icon icon={icon} size="sm" />
                    <Text as="span" variant="bodySmall" truncate>
                      {label}
                    </Text>
                  </div>
                ))}
                <div className="flex items-center gap-2 px-2 py-1">
                  <Icon icon={Inbox} size="sm" />
                  <Text as="span" variant="bodySmall">
                    Inbox
                  </Text>
                </div>
                <div className="mt-2 flex items-center justify-between gap-2 px-2 py-1 text-muted">
                  <Text as="span" variant="kicker">
                    Explorer
                  </Text>
                  <Icon icon={Plus} size="sm" />
                </div>
              </div>
              <div className="flex shrink-0 items-center justify-between border-t border-divider px-4 py-2">
                <Icon icon={Trash2} size="sm" />
                <Icon icon={Settings} size="sm" />
              </div>
            </>
          ) : (
            <div className="flex min-h-0 flex-col gap-3 p-4 md:gap-5 md:p-5">
              <Text as="span" variant="h3">
                {editor ? 'Notes' : 'Homebase'}
              </Text>
              {editor ? (
                <div className="flex flex-col gap-3">
                  {preview.visible('view') ? (
                    <div className="flex gap-3 border-b border-divider">
                      <Text
                        as="span"
                        variant="note"
                        tone="accent"
                        className="border-b-2 border-accent pb-1"
                      >
                        Document
                      </Text>
                      <Text as="span" variant="note" tone="muted">
                        List
                      </Text>
                    </div>
                  ) : null}
                  <div className="flex flex-wrap items-center gap-3">
                    {preview.visible('insert') ? <Icon icon={Plus} size="sm" /> : null}
                    <Text as="span" variant="bodySmall" className="font-semibold">
                      B
                    </Text>
                    <Text as="span" variant="bodySmall" className="italic">
                      I
                    </Text>
                    {preview.visible('advanced') ? (
                      <Text as="span" variant="caption" tone="muted">
                        Markdown
                      </Text>
                    ) : null}
                  </div>
                  <span className="h-1.5 w-11/12 rounded-full bg-divider" />
                  <span className="h-1.5 w-2/3 rounded-full bg-divider" />
                  {preview.visible('status') ? (
                    <Text
                      as="span"
                      variant="caption"
                      tone="muted"
                      className="border-t border-divider pt-2"
                    >
                      Status bar
                    </Text>
                  ) : null}
                </div>
              ) : (
                <>
                  <div className="grid grid-cols-2 gap-2">
                    <div className="flex items-center gap-2 rounded-md bg-accent-fill p-3 text-background">
                      <Icon icon={CircleCheck} size="sm" />
                      <Text as="span" variant="note" className="font-semibold text-background">
                        My Day
                      </Text>
                    </div>
                    <div className="flex items-center gap-2 rounded-md border border-divider p-3">
                      <Icon icon={FilePlus} size="sm" />
                      <Text as="span" variant="note">
                        New note
                      </Text>
                    </div>
                  </div>
                  <div className="hidden flex-col gap-3 md:flex">
                    <Text
                      as="span"
                      variant="bodySmall"
                      className="border-b border-divider pb-2 font-semibold"
                    >
                      Recently viewed
                    </Text>
                    {[true, false].map((first) => (
                      <div key={String(first)} className="flex items-center gap-2">
                        <span className="size-3 rounded-sm bg-accent/40" />
                        <span
                          className={cn('h-1.5 rounded-full bg-divider', first ? 'w-4/5' : 'w-3/5')}
                        />
                      </div>
                    ))}
                  </div>
                </>
              )}
            </div>
          )}
        </div>
      )}
    </div>
  );
}

const sections = {
  theme: {
    heading: 'Choose your theme',
    detail: 'Follow your device or choose a mode for this browser.',
  },
  sidebar: {
    heading: 'Choose your shortcuts',
    detail: 'Pick the pages you use most. You can change these anytime.',
  },
  ai: {
    heading: 'Set up AI',
    detail: 'Choose your companion and AI provider.',
  },
  tools: {
    heading: 'Choose your tools',
    detail: 'Control which tools stay visible while you work.',
  },
};

type DialogProps = ZenLayoutPreferences & { readonly onClose: () => void };

export function PreferencesDialog(props: DialogProps): ReactNode {
  const client = useOptionalApiClient();
  return client ? <AccountPreferences {...props} /> : <PreferencesForm {...props} />;
}

function AccountPreferences(props: DialogProps): ReactNode {
  const ai = useAiPreferences(props.preview.section === 'ai');
  return <PreferencesForm {...props} ai={ai} />;
}

function PreferencesForm({
  preview,
  narrow,
  showPet,
  onClose,
  ai,
}: DialogProps & { readonly ai?: AiSetup }): ReactNode {
  const { workspace } = useOptionalWorkspace() ?? {};
  const choices = sidebarChoices.filter(
    ({ id }) =>
      (id !== 'daily' || workspace?.canUseDailyNotes !== false) &&
      (id !== 'pet' || showPet === true),
  );
  const { section, demoTourPaused } = preview;
  const welcome = preview.welcome && !demoTourPaused;
  const saving = preview.saving || ai?.saving === true;
  const first = welcome && section === 'theme';
  const { heading, detail } = sections[section];
  const step = useRef<HTMLDivElement>(null);
  function changeStep(next: 'theme' | 'sidebar' | 'ai'): void {
    preview.selectSection(next);
    step.current?.focus({ preventScroll: true });
  }

  async function apply(): Promise<void> {
    if (saving) return;
    const aiChange = ai?.changed ? await ai.save() : undefined;
    if (aiChange === null) {
      if (section !== 'ai') changeStep('ai');
      return;
    }
    await preview.apply(onClose, aiChange);
  }

  return (
    <Dialog
      open
      titleIcon={welcome ? Sparkles : Settings}
      title={welcome ? 'Make Nix yours' : 'Preferences'}
      {...(demoTourPaused ? { subtitle: 'You’ll return to the tour.' } : {})}
      presentation="workspace"
      className="sm:max-h-184 sm:max-w-4xl sm:any-pointer-coarse:max-h-208"
      onClose={() => {
        if (!saving) onClose();
      }}
      actions={
        <div className="flex w-full items-center justify-between gap-2 border-t border-divider pt-3">
          <Button
            variant="subtle"
            disabled={saving}
            onClick={
              welcome && !first
                ? () => {
                    changeStep(section === 'ai' ? 'sidebar' : 'theme');
                  }
                : onClose
            }
          >
            {welcome && !first ? <Icon icon={ArrowLeft} size="sm" /> : null}
            {welcome ? (first ? 'Skip for now' : 'Back') : 'Cancel'}
          </Button>
          {welcome && section === 'sidebar' && ai ? (
            <Button
              variant="ghost"
              disabled={saving}
              onClick={() => {
                changeStep('ai');
              }}
            >
              <Icon icon={Sparkles} size="sm" className="hidden sm:block" />
              Set up AI
            </Button>
          ) : null}
          <Button
            variant="primary"
            disabled={
              saving ||
              (section === 'ai' && ai?.modelLookupBlocked === true) ||
              (!welcome && !preview.changed && !ai?.changed)
            }
            onClick={() => {
              if (first) changeStep('sidebar');
              else void apply();
            }}
          >
            {saving
              ? 'Saving…'
              : first
                ? 'Continue'
                : welcome
                  ? 'Finish setup'
                  : 'Apply preferences'}
            {first ? <Icon icon={ArrowRight} size="sm" /> : null}
          </Button>
        </div>
      }
    >
      {welcome ? (
        <div ref={step} tabIndex={-1} className="flex items-center gap-3 pb-2 outline-none">
          <Text variant="note" tone="accent" role="status" className="font-medium">
            {first
              ? '1 of 2 · Appearance'
              : section === 'ai'
                ? 'Optional · AI'
                : '2 of 2 · Sidebar'}
          </Text>
          <div className="flex flex-1 gap-1.5" aria-hidden="true">
            <span className="h-1 flex-1 rounded-full bg-accent-fill" />
            <span
              className={cn(
                'h-1 flex-1 rounded-full motion-safe:transition-colors',
                first ? 'bg-divider' : 'bg-accent-fill',
              )}
            />
          </div>
        </div>
      ) : (
        <div className="pb-2 md:self-start">
          <Segmented
            label="Preference sections"
            value={section}
            onChange={(value) => {
              if (!saving) preview.selectSection(value);
            }}
            options={[
              { value: 'theme', label: 'Theme' },
              { value: 'sidebar', label: 'Sidebar' },
              { value: 'tools', label: 'Tools' },
              ...(ai ? [{ value: 'ai' as const, label: 'AI' }] : []),
            ]}
          />
        </div>
      )}
      <div
        key={section}
        className="flex min-h-0 min-w-0 flex-1 flex-col gap-4 overflow-y-auto overscroll-contain md:grid md:grid-cols-2 md:grid-rows-1 md:gap-6 md:overflow-hidden"
      >
        <div className="@container flex min-w-0 shrink-0 flex-col gap-4 px-1 py-2 md:min-h-0 md:overflow-y-auto md:px-2">
          <div className="flex flex-col gap-1">
            <Text variant="h2" as="h3">
              {heading}
            </Text>
            <Text variant="bodySmall" tone="muted">
              {detail}
            </Text>
          </div>
          <fieldset disabled={saving} aria-busy={saving} className="flex min-w-0 flex-col gap-3">
            {section === 'theme' ? (
              <Appearance preview={preview} />
            ) : section === 'sidebar' ? (
              <Shortcuts preview={preview} choices={choices} />
            ) : section === 'ai' && ai ? (
              <AiControls ai={ai} />
            ) : (
              <Tools preview={preview} narrow={narrow} />
            )}
          </fieldset>
        </div>
        <PreviewPane
          name={workspace?.name ?? 'Workspace'}
          preview={preview}
          choices={choices}
          ai={ai}
        />
      </div>
      {preview.saveFailed ? (
        <Text variant="bodySmall" role="alert">
          Could not save your preferences. Try again.
        </Text>
      ) : null}
    </Dialog>
  );
}
