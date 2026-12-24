import {
  Button,
  Dialog,
  Field,
  Icon,
  Input,
  Listbox,
  Segmented,
  Textarea,
  Text,
  cn,
  fieldLabel,
  focusRing,
  useListbox,
  type ListboxOption,
} from '@nix/ui';
import {
  LayoutTemplate,
  Link2,
  MessageSquare,
  MessagesSquare,
  PencilRuler,
  Sheet,
  Sparkles,
  Upload,
  type LucideIcon,
} from 'lucide-react';
import { useAiConfigured } from '@nix/web-platform/api/use-ai-configured';
import { useEffect, useId, useRef, useState, type ReactNode, type SyntheticEvent } from 'react';

import { findViewKind } from '@nix/web-views/core/view-kinds';
import { recipeFields, searchRanked } from '@nix/web-views/core/view-type-picker';
import type { TemplateLibraryStatus } from '@nix/web-templates/templates/use-templates';
import type { TemplateSummary } from '@nix/web-templates/templates/template-api';
import {
  RECIPE_GROUPS,
  STRUCTURED_RECIPES,
  type StructuredRecipeId,
} from '@nix/web-views/wizard/structured-recipes';

import { captureLayouts } from './capture-formats';

type NewItemKind = 'canvas' | 'spreadsheet';

type NewItemDialogMode =
  | { readonly kind: 'item'; readonly type: NewItemKind }
  | { readonly kind: 'structured' }
  | { readonly kind: 'link' };

const UUID = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';

/** The item a pasted Nix link (`...?item=<id>`) or a bare id names, or null. */
export function pastedItemId(text: string): string | null {
  const found = new RegExp(`(?:[?&]item=|^)(${UUID})(?:&|$)`, 'i').exec(text.trim());
  return found?.[1]?.toLowerCase() ?? null;
}

/** An item offered as a link target: `detail` says where it is when that is another workspace. */
export interface LinkTargetHit {
  readonly id: string;
  readonly title: string;
  readonly detail: string | null;
}

/** What each plain kind is called, in the dialog's title and button and as its default title. */
const NEW_ITEM_KINDS: Readonly<
  Record<NewItemKind, { readonly noun: string; readonly untitled: string }>
> = {
  canvas: { noun: 'canvas', untitled: 'Untitled canvas' },
  spreadsheet: { noun: 'sheet', untitled: 'Untitled spreadsheet' },
};

export interface NewItemDialogProps {
  /** The item selected in the tree, offered as a place to create inside; null when none is. */
  readonly childDestination: { readonly id: string; readonly name: string } | null;
  readonly initialTitle: string;
  readonly insideByDefault: boolean;
  readonly templates: readonly TemplateSummary[];
  readonly templateStatus: TemplateLibraryStatus;
  readonly onClose: () => void;
  readonly onCreate: (parentId: string | null, title: string, type: NewItemKind) => void;
  readonly onCreateLink: (parentId: string | null, targetItemId: string, title: string) => void;
  /** Items whose title or text matches, across every workspace the person can read. */
  readonly onSearchItems: (
    needle: string,
    signal: AbortSignal,
  ) => Promise<readonly LinkTargetHit[]>;
  readonly onChat: (parentId: string | null) => void;
  readonly onGroupChat: () => void;
  readonly onRequest: (parentId: string | null, prompt: string) => void;
  readonly onUpload: (parentId: string | null) => void;
  readonly onStartStructured: (parentId: string | null, recipe: StructuredRecipeId) => void;
  readonly onStartTemplate: (parentId: string | null, templateId: string) => void;
  readonly onBrowseTemplates: (parentId: string | null) => void;
}

type Place = 'root' | 'inside';

function titleOf(mode: NewItemDialogMode): string {
  switch (mode.kind) {
    case 'item':
      return `New ${NEW_ITEM_KINDS[mode.type].noun}`;
    case 'structured':
      return 'New list, board or tracker';
    case 'link':
      return 'New link';
  }
}

/** A row in the structured and template lists: a name and the sentence that explains it. */
function Choice(props: {
  readonly label: string;
  readonly detail: string | null;
  readonly icon?: LucideIcon;
  readonly onChoose: () => void;
}): ReactNode {
  return (
    <li>
      <button
        type="button"
        onClick={props.onChoose}
        className={cn(
          'flex min-w-0 w-full items-start gap-3 px-3 py-2.5 text-left hover:bg-accent/10',
          focusRing,
        )}
      >
        <Icon icon={props.icon ?? LayoutTemplate} size="sm" className="mt-0.5 shrink-0" />
        <span className="flex min-w-0 flex-col gap-0.5">
          <Text as="span" variant="body" className="break-words">
            {props.label}
          </Text>
          {props.detail === null || props.detail === '' ? null : (
            <Text as="span" variant="caption" tone="muted" className="break-words">
              {props.detail}
            </Text>
          )}
        </span>
      </button>
    </li>
  );
}

export function NewItemDialog(props: NewItemDialogProps): ReactNode {
  const { childDestination, onClose } = props;
  // A canvas or sheet chosen from the structured list moves on to naming it, in the same dialog.
  const [mode, setMode] = useState<NewItemDialogMode>({ kind: 'structured' });
  const [place, setPlace] = useState<Place>(props.insideByDefault ? 'inside' : 'root');
  const [title, setTitle] = useState(props.initialTitle);
  const [target, setTarget] = useState('');
  const [picked, setPicked] = useState<LinkTargetHit | null>(null);
  const [hits, setHits] = useState<{
    readonly needle: string;
    readonly found: readonly LinkTargetHit[] | 'failed';
  } | null>(null);
  const { onSearchItems } = props;
  // Three characters is the shortest search Core runs; a pasted link or id is not searched.
  const needle = target.trim().length >= 3 && pastedItemId(target) === null ? target.trim() : '';
  useEffect(() => {
    if (needle === '') return;
    const controller = new AbortController();
    const timer = setTimeout(() => {
      onSearchItems(needle, controller.signal).then(
        (found) => {
          if (!controller.signal.aborted) setHits({ needle, found });
        },
        () => {
          if (!controller.signal.aborted) setHits({ needle, found: 'failed' });
        },
      );
    }, 250);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [needle, onSearchItems]);
  const titleRef = useRef<HTMLInputElement>(null);
  // Naming starts at once, including after a canvas or sheet is picked from the structured list.
  useEffect(() => {
    if (mode.kind === 'item') titleRef.current?.focus();
  }, [mode]);
  const placeHintId = useId();

  const parentId = place === 'inside' && childDestination !== null ? childDestination.id : null;
  const done = (action: () => void): void => {
    action();
    onClose();
  };

  const placeControl =
    childDestination === null ? (
      <Text variant="note" tone="muted" id={placeHintId}>
        It goes at the top of the workspace. Select an item in the tree first to put it inside one.
      </Text>
    ) : (
      <div className="flex flex-col gap-1.5">
        <span aria-hidden="true" className={fieldLabel}>
          Where
        </span>
        <Segmented<Place>
          label="Where"
          value={place}
          onChange={setPlace}
          options={[
            { value: 'root', label: 'Top of workspace' },
            { value: 'inside', label: `Inside ${childDestination.name}` },
          ]}
        />
      </div>
    );

  if (mode.kind === 'link') {
    const targetId = picked?.id ?? pastedItemId(target);
    const found = hits?.needle === needle ? hits.found : null;
    const submit = (event: SyntheticEvent): void => {
      event.preventDefault();
      if (targetId === null) return;
      done(() => {
        props.onCreateLink(parentId, targetId, title.trim());
      });
    };
    return (
      <Dialog
        open
        title={titleOf(mode)}
        onClose={onClose}
        initialFocus={titleRef}
        actions={
          <>
            <Button variant="ghost" onClick={onClose}>
              Cancel
            </Button>
            <Button type="submit" form="new-link-form" disabled={targetId === null}>
              Create link
            </Button>
          </>
        }
      >
        <form id="new-link-form" onSubmit={submit} className="flex min-w-0 flex-col gap-4">
          {picked !== null ? (
            <div className="flex flex-col gap-1.5">
              <span className={fieldLabel}>Link to</span>
              <div className="flex min-w-0 items-center justify-between gap-2">
                <Text variant="body" className="wrap-anywhere">
                  {picked.title}
                  {picked.detail === null ? null : (
                    <Text as="span" variant="caption" tone="muted">
                      {' '}
                      in {picked.detail}
                    </Text>
                  )}
                </Text>
                <Button
                  variant="ghost"
                  onClick={() => {
                    setPicked(null);
                  }}
                >
                  Change
                </Button>
              </div>
            </div>
          ) : (
            <div className="flex min-w-0 flex-col gap-1">
              <Field
                label="Link to"
                hint="Search by name, in this workspace or another. A pasted item link works too."
              >
                {(control) => (
                  <Input
                    {...control}
                    ref={titleRef}
                    type="search"
                    value={target}
                    placeholder="Find an item"
                    onChange={(event) => {
                      setTarget(event.currentTarget.value);
                    }}
                  />
                )}
              </Field>
              {needle === '' ? null : found === null ? (
                <Text variant="note" tone="muted" role="status">
                  Finding items…
                </Text>
              ) : found === 'failed' ? (
                <Text variant="note" tone="muted" role="status">
                  The search did not work. Try again.
                </Text>
              ) : found.length === 0 ? (
                <Text variant="note" tone="muted" role="status">
                  Nothing matches.
                </Text>
              ) : (
                <ul
                  aria-label="Matching items"
                  className="max-h-64 overflow-y-auto rounded-md border border-divider"
                >
                  {found.map((hit) => (
                    <Choice
                      key={hit.id}
                      label={hit.title}
                      detail={hit.detail}
                      icon={Link2}
                      onChoose={() => {
                        setPicked(hit);
                        // The link takes its target's name unless one was already typed.
                        if (title.trim() === '') setTitle(hit.title.slice(0, 240));
                      }}
                    />
                  ))}
                </ul>
              )}
            </div>
          )}
          <Field label="Title" hint="Left empty, the link is called Link.">
            {(control) => (
              <Input
                {...control}
                value={title}
                placeholder="Link"
                maxLength={240}
                onChange={(event) => {
                  setTitle(event.currentTarget.value);
                }}
              />
            )}
          </Field>
          {placeControl}
        </form>
      </Dialog>
    );
  }

  if (mode.kind === 'item') {
    const kind = NEW_ITEM_KINDS[mode.type];
    const submit = (event: SyntheticEvent): void => {
      event.preventDefault();
      const trimmed = title.trim();
      done(() => {
        props.onCreate(parentId, trimmed === '' ? kind.untitled : trimmed, mode.type);
      });
    };
    return (
      <Dialog
        open
        title={titleOf(mode)}
        onClose={onClose}
        initialFocus={titleRef}
        actions={
          <>
            <Button variant="ghost" onClick={onClose}>
              Cancel
            </Button>
            <Button type="submit" form="new-item-form">
              Create {kind.noun}
            </Button>
          </>
        }
      >
        <form id="new-item-form" onSubmit={submit} className="flex min-w-0 flex-col gap-4">
          <Field label="Title" hint={`Left empty, it is called "${kind.untitled}".`}>
            {(control) => (
              <Input
                {...control}
                ref={titleRef}
                value={title}
                maxLength={240}
                placeholder={kind.untitled}
                onChange={(event) => {
                  setTitle(event.currentTarget.value);
                }}
              />
            )}
          </Field>
          {placeControl}
        </form>
      </Dialog>
    );
  }

  return (
    <StructuredPicker
      {...props}
      parentId={parentId}
      placeControl={placeControl}
      setMode={setMode}
      done={done}
    />
  );
}

/** Common layouts first: the three most-made structures, with the sentence that sells each. */
const COMMON: readonly StructuredRecipeId[] = captureLayouts;
const COMMON_DETAIL: Readonly<Record<string, string>> = {
  list: 'Keep track of tasks or ideas',
  board: 'Move cards from To do to Done',
  'habit-tracker': 'Check off habits each day',
};

/** One thing the dialog can create: a row in the list, found by its label, detail or keywords. */
interface Entry {
  readonly id: string;
  readonly label: string;
  readonly detail: string;
  readonly icon: LucideIcon;
  readonly group: string;
  readonly rest: readonly string[];
  readonly run: () => void;
}

/** Structured recipes, the plain kinds and the workspace's templates in one searchable list. */
function StructuredPicker(
  props: NewItemDialogProps & {
    readonly parentId: string | null;
    readonly placeControl: ReactNode;
    readonly setMode: (mode: NewItemDialogMode) => void;
    readonly done: (action: () => void) => void;
  },
): ReactNode {
  const { parentId, placeControl, setMode, done, onClose, templates, templateStatus } = props;
  const [query, setQuery] = useState('');
  const aiConfigured = useAiConfigured();
  const [asking, setAsking] = useState(false);
  const [prompt, setPrompt] = useState('');
  const searchRef = useRef<HTMLInputElement>(null);
  const promptRef = useRef<HTMLTextAreaElement>(null);
  useEffect(() => {
    if (asking) promptRef.current?.focus();
  }, [asking]);

  const kind = (
    id: string,
    label: string,
    detail: string,
    icon: LucideIcon,
    keywords: readonly string[],
    run: () => void,
  ): Entry => ({
    id: `kind:${id}`,
    label,
    detail,
    icon,
    group: 'Create or add',
    rest: [detail, ...keywords],
    run,
  });
  const entries: readonly Entry[] = [
    ...COMMON.map((id): Entry => {
      const recipe = STRUCTURED_RECIPES.find((candidate) => candidate.id === id);
      return {
        id: `recipe:${id}`,
        label: recipe?.label ?? id,
        detail: COMMON_DETAIL[id] ?? '',
        icon: findViewKind(recipe?.viewKind ?? '')?.icon ?? LayoutTemplate,
        group: 'Common layouts',
        rest: recipe === undefined ? [] : recipeFields(recipe).rest,
        run: () => {
          done(() => {
            props.onStartStructured(parentId, id);
          });
        },
      };
    }),
    ...RECIPE_GROUPS.flatMap((group) =>
      STRUCTURED_RECIPES.filter(
        (recipe) => recipe.group === group && !COMMON.includes(recipe.id),
      ).map((recipe): Entry => ({
        id: `recipe:${recipe.id}`,
        label: recipe.label,
        detail: recipe.detail,
        icon: findViewKind(recipe.viewKind)?.icon ?? LayoutTemplate,
        group,
        rest: recipeFields(recipe).rest,
        run: () => {
          done(() => {
            props.onStartStructured(parentId, recipe.id);
          });
        },
      })),
    ),
    kind(
      'canvas',
      'Canvas',
      'A freeform board for shapes, notes and drawings',
      PencilRuler,
      ['whiteboard', 'drawing', 'diagram'],
      () => {
        setMode({ kind: 'item', type: 'canvas' });
      },
    ),
    kind(
      'sheet',
      'Sheet',
      'A spreadsheet with formulas',
      Sheet,
      ['spreadsheet', 'table', 'csv', 'excel'],
      () => {
        setMode({ kind: 'item', type: 'spreadsheet' });
      },
    ),
    kind(
      'link',
      'Link',
      'Point at an item in this workspace or another.',
      Link2,
      ['url', 'reference', 'shortcut'],
      () => {
        setMode({ kind: 'link' });
      },
    ),
    ...(aiConfigured
      ? [
          kind(
            'chat',
            'Chat',
            'Start a saved AI conversation.',
            MessageSquare,
            ['conversation', 'companion', 'ai'],
            () => {
              done(() => {
                props.onChat(parentId);
              });
            },
          ),
        ]
      : []),
    kind(
      'group-chat',
      'Group chat',
      'Message several people and pets together.',
      MessagesSquare,
      ['conversation', 'people', 'team'],
      () => {
        done(props.onGroupChat);
      },
    ),
    kind(
      'upload',
      'Upload',
      'Add files from your device.',
      Upload,
      ['file', 'pdf', 'image', 'document', 'attachment'],
      () => {
        done(() => {
          props.onUpload(parentId);
        });
      },
    ),
    ...templates.map((template): Entry => ({
      id: `template:${template.id}`,
      label: template.title,
      detail: template.description ?? '',
      icon: LayoutTemplate,
      group: 'From a template',
      rest: [template.description ?? ''],
      run: () => {
        done(() => {
          props.onStartTemplate(parentId, template.id);
        });
      },
    })),
  ];
  const searching = query.trim() !== '';
  const shown = searchRanked(entries, query, (entry) => ({
    label: entry.label,
    rest: entry.rest,
  }));
  const options: ListboxOption[] = shown.map((entry) => ({
    id: entry.id,
    label: entry.label,
    hint: entry.detail,
    icon: entry.icon,
    ...(searching ? {} : { group: entry.group }),
  }));
  const listbox = useListbox(options, (option) => {
    shown.find((entry) => entry.id === option.id)?.run();
  });

  if (asking && aiConfigured) {
    return (
      <Dialog
        open
        title={titleOf({ kind: 'structured' })}
        onClose={onClose}
        initialFocus={promptRef}
        actions={
          <>
            <Button
              variant="ghost"
              onClick={() => {
                setAsking(false);
              }}
            >
              Back
            </Button>
            <Button type="submit" form="ask-companion-form" disabled={!prompt.trim()}>
              <Icon icon={Sparkles} size="sm" />
              Ask AI
            </Button>
          </>
        }
      >
        <form
          id="ask-companion-form"
          className="flex min-w-0 flex-col gap-4"
          onSubmit={(event) => {
            event.preventDefault();
            const request = prompt.trim();
            if (request)
              done(() => {
                props.onRequest(parentId, request);
              });
          }}
        >
          <Field label="Create with AI">
            {(control) => (
              <Textarea
                {...control}
                ref={promptRef}
                rows={3}
                maxLength={2000}
                placeholder="A BMI calculator"
                value={prompt}
                onChange={(event) => {
                  setPrompt(event.currentTarget.value);
                }}
              />
            )}
          </Field>
          {placeControl}
        </form>
      </Dialog>
    );
  }

  return (
    <Dialog
      open
      title={titleOf({ kind: 'structured' })}
      onClose={onClose}
      initialFocus={searchRef}
      actions={
        <>
          {aiConfigured ? (
            <Button
              variant="ghost"
              onClick={() => {
                setPrompt(query.trim());
                setAsking(true);
              }}
            >
              <Icon icon={Sparkles} size="sm" />
              Ask AI
            </Button>
          ) : null}
          <Button
            variant="ghost"
            onClick={() => {
              done(() => {
                props.onBrowseTemplates(parentId);
              });
            }}
          >
            Manage templates
          </Button>
        </>
      }
    >
      <div className="flex min-w-0 flex-col gap-4">
        <Input
          ref={searchRef}
          role="combobox"
          aria-expanded={listbox.expanded}
          aria-autocomplete="list"
          autoComplete="off"
          aria-controls={listbox.id}
          aria-activedescendant={listbox.activeOptionId}
          aria-label="Search what to create"
          placeholder="Search what to create"
          value={query}
          onChange={(event) => {
            setQuery(event.target.value);
          }}
          onKeyDown={(event) => {
            listbox.onKeyDown(event);
          }}
        />
        <Listbox
          label="What to create"
          options={options}
          controller={listbox}
          emptyMessage={`Nothing matches "${query.trim()}"`}
          className="max-h-[min(24rem,50dvh)] overflow-y-auto"
        />
        {searching || templates.length > 0 ? null : (
          <Text variant="note" tone="muted" role="status">
            {templateStatus === 'loading'
              ? 'Loading templates…'
              : templateStatus === 'error'
                ? 'Templates are unavailable.'
                : 'This workspace has no templates yet. Manage templates to make one.'}
          </Text>
        )}
        {placeControl}
      </div>
    </Dialog>
  );
}
