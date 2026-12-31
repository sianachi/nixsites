import { Button, Field, Input, Select, Text, Textarea, useUndo } from '@nix/ui';
import { Plus, ChevronDown, ChevronUp, Copy, Trash2 } from 'lucide-react';
import { Icon } from '@nix/ui';
import { useEffect, useRef, useState, type DragEvent, type ReactNode } from 'react';

import type {
  InteractiveFormDefinition,
  PropertyDefinition,
} from '@nix/web-collections/core/container-model';
import { insertAt, useUndoRemove } from '../core/use-undo-remove';
import { BlockEditor } from './editor/block-editor';
import { PageConditions } from './editor/conditions';
import { Grip } from './editor/grip';
import { conditionsText } from './editor/logic';
import { duplicateBlock, duplicatePage, locateBlock, moveBlock, movePage } from './editor/move';
import { InteractiveFormRespondentPreview } from './editor/preview';
import { PublishingControls } from './editor/publishing-controls';
import { normalizeInteractiveForm } from './interactive-form-rules';

export { InteractiveFormRespondentPreview };

type Pages = InteractiveFormDefinition['pages'];
interface Dragged {
  readonly kind: 'block' | 'page';
  readonly id: string;
}

export const EMPTY_INTERACTIVE_FORM: InteractiveFormDefinition = {
  pages: [
    {
      id: 'page-1',
      title: 'Your response',
      description: null,
      visibleWhen: [],
      blocks: [],
    },
  ],
  titleMode: 'generated',
  titleFieldBlockId: null,
  confirmationTitle: 'Response received',
  confirmationMessage: 'Your response has been added.',
};

export function InteractiveFormEditor({
  form,
  schema,
  itemId,
  viewId,
  onChange,
  showPublishing = true,
}: {
  readonly form: InteractiveFormDefinition;
  readonly schema: readonly PropertyDefinition[];
  readonly itemId: string | null;
  readonly viewId: string;
  readonly onChange: (form: InteractiveFormDefinition) => void;
  readonly showPublishing?: boolean;
}): ReactNode {
  const [previewing, setPreviewing] = useState(false);
  const fields = form.pages
    .flatMap((page) => page.blocks)
    .filter((block) => block.kind === 'field');

  function commit(next: InteractiveFormDefinition): void {
    onChange(normalizeInteractiveForm(next, schema));
  }

  const { track } = useUndoRemove(form, commit);
  const undo = useUndo();
  const latest = useRef({ form, commit });
  useEffect(() => {
    latest.current = { form, commit };
  });
  const [pageBoundary, setPageBoundary] = useState<number | null>(null);
  const [dragged, setDragged] = useState<Dragged | null>(null);

  /** Arrows, drag, duplicate: one commit and one Undo entry. Undo keeps later edits where it can. */
  function rearrange(label: string, pages: Pages, inverse: (pages: Pages) => Pages): void {
    const before = form.pages;
    const after = normalizeInteractiveForm({ ...form, pages }, schema).pages;
    commit({ ...form, pages });
    undo.push(label, () => {
      const now = latest.current.form;
      const restored =
        JSON.stringify(now.pages) === JSON.stringify(after) ? before : inverse(now.pages);
      latest.current.commit({ ...now, pages: restored });
    });
  }

  function moveBlockTo(blockId: string, toPageId: string, toIndex: number): void {
    const from = locateBlock(form.pages, blockId);
    if (from === null) return;
    const label =
      form.pages.flatMap((page) => page.blocks).find((block) => block.id === blockId)?.text ??
      'block';
    const target = from.pageId === toPageId && from.index < toIndex ? toIndex - 1 : toIndex;
    if (from.pageId === toPageId && from.index === target) return;
    rearrange(`Moved ${label}`, moveBlock(form.pages, blockId, toPageId, target), (pages) =>
      moveBlock(pages, blockId, from.pageId, from.index),
    );
  }

  function movePageTo(pageId: string, toIndex: number): void {
    const from = form.pages.findIndex((page) => page.id === pageId);
    const moved = form.pages[from];
    if (!moved || from === toIndex) return;
    rearrange(`Moved ${moved.title}`, movePage(form.pages, pageId, toIndex), (pages) =>
      movePage(pages, pageId, from),
    );
  }

  function afterMidpoint(event: DragEvent): boolean {
    const box = event.currentTarget.getBoundingClientRect();
    return event.clientY >= box.top + box.height / 2;
  }

  function dropOn(event: DragEvent, drop: (after: boolean) => void): void {
    if (dragged === null) return;
    event.preventDefault();
    event.stopPropagation();
    drop(afterMidpoint(event));
    setPageBoundary(null);
    setDragged(null);
  }

  function updatePage(
    index: number,
    change: Partial<InteractiveFormDefinition['pages'][number]>,
  ): void {
    commit({
      ...form,
      pages: form.pages.map((page, position) =>
        position === index ? { ...page, ...change } : page,
      ),
    });
  }

  return (
    <section
      aria-label="Interactive form designer"
      className="@container flex min-w-0 flex-col gap-3 border-l-2 border-accent pl-2 sm:pl-3"
    >
      <div>
        <Text variant="h4" as="h3" className="wrap-anywhere">
          Form flow
        </Text>
        <Text variant="note" tone="muted">
          Conditions use answers from earlier fields.
        </Text>
      </div>
      <nav aria-label="Page flow" className="flex min-w-0 flex-col gap-1">
        <Text variant="caption" tone="muted">
          Flow
        </Text>
        <ol className="m-0 flex min-w-0 list-none flex-wrap items-center gap-1 p-0">
          {form.pages.map((page, index) => {
            const earlierFields = form.pages
              .slice(0, index)
              .flatMap((entry) => entry.blocks)
              .filter((entry) => entry.kind === 'field');
            return (
              <li key={page.id} className="flex min-w-0 items-center gap-1">
                {index === 0 ? null : (
                  <span aria-hidden="true" className="text-muted">
                    →
                  </span>
                )}
                <button
                  type="button"
                  className="min-h-8 min-w-0 rounded-md border border-divider px-2 text-left any-pointer-coarse:min-h-11"
                  onClick={() => {
                    const target = document.getElementById(`form-page-${page.id}`);
                    if (typeof target?.scrollIntoView === 'function') target.scrollIntoView();
                    target?.querySelector<HTMLElement>('input')?.focus();
                  }}
                >
                  <Text variant="note" as="span" className="wrap-anywhere">
                    {String(index + 1)}. {page.title}
                    {page.visibleWhen.length === 0
                      ? ''
                      : ` · if ${conditionsText(page.visibleWhen, earlierFields)}`}
                  </Text>
                </button>
              </li>
            );
          })}
          <li className="flex items-center gap-1">
            <span aria-hidden="true" className="text-muted">
              →
            </span>
            <Text variant="note" tone="muted" as="span">
              {form.confirmationTitle}
            </Text>
          </li>
        </ol>
      </nav>
      <Button
        variant="secondary"
        className="self-start"
        onClick={() => {
          setPreviewing((current) => !current);
        }}
      >
        {previewing ? 'Close preview' : 'Preview'}
      </Button>
      {previewing ? <InteractiveFormRespondentPreview form={form} schema={schema} /> : null}

      {form.pages.map((page, pageIndex) => (
        <div
          key={page.id}
          id={`form-page-${page.id}`}
          data-page={page.id}
          className="relative flex min-w-0 flex-col gap-2 rounded-md border border-divider p-3"
          onDragOver={(event) => {
            if (dragged !== null) event.preventDefault();
            if (dragged?.kind === 'page')
              setPageBoundary(pageIndex + (afterMidpoint(event) ? 1 : 0));
          }}
          onDrop={(event) => {
            if (dragged?.kind === 'page') {
              dropOn(event, (after) => {
                // The marker names a boundary before removal. Arrow buttons already name the final index.
                const boundary = pageIndex + (after ? 1 : 0);
                const from = form.pages.findIndex((candidate) => candidate.id === dragged.id);
                movePageTo(dragged.id, from < boundary ? boundary - 1 : boundary);
              });
            } else if (dragged !== null) {
              // Dropped on the page itself, not on a block: it goes to the end.
              dropOn(event, () => {
                moveBlockTo(dragged.id, page.id, page.blocks.length + 1);
              });
            }
          }}
        >
          {dragged?.kind === 'page' && pageBoundary === pageIndex ? (
            <span
              aria-hidden="true"
              className="pointer-events-none absolute inset-x-0 -top-2 h-0.5 bg-accent"
            />
          ) : null}
          {dragged?.kind === 'page' &&
          pageBoundary === form.pages.length &&
          pageIndex === form.pages.length - 1 ? (
            <span
              aria-hidden="true"
              className="pointer-events-none absolute inset-x-0 -bottom-2 h-0.5 bg-accent"
            />
          ) : null}
          <div className="flex flex-wrap items-end gap-2">
            {form.pages.length === 1 ? null : (
              <Grip
                label={`Drag ${page.title} to reorder`}
                onDragStart={() => {
                  setPageBoundary(null);
                  setDragged({ kind: 'page', id: page.id });
                }}
                onDragEnd={() => {
                  setDragged(null);
                }}
              />
            )}
            <Field
              label={`Page ${String(pageIndex + 1)} title`}
              className="min-w-full @md:min-w-0 @md:flex-1"
            >
              {(control) => (
                <Input
                  {...control}
                  value={page.title}
                  onChange={(event) => {
                    updatePage(pageIndex, { title: event.target.value });
                  }}
                />
              )}
            </Field>
            {form.pages.length === 1 ? null : (
              <>
                <Button
                  variant="icon"
                  disabled={pageIndex === 0}
                  aria-label={`Move ${page.title} up`}
                  onClick={() => {
                    movePageTo(page.id, pageIndex - 1);
                  }}
                >
                  <Icon icon={ChevronUp} size="sm" />
                </Button>
                <Button
                  variant="icon"
                  disabled={pageIndex === form.pages.length - 1}
                  aria-label={`Move ${page.title} down`}
                  onClick={() => {
                    movePageTo(page.id, pageIndex + 1);
                  }}
                >
                  <Icon icon={ChevronDown} size="sm" />
                </Button>
                <Button
                  variant="icon"
                  aria-label={`Duplicate ${page.title}`}
                  onClick={() => {
                    const copy = duplicatePage(page);
                    rearrange(
                      `Duplicated ${page.title}`,
                      [
                        ...form.pages.slice(0, pageIndex + 1),
                        copy,
                        ...form.pages.slice(pageIndex + 1),
                      ],
                      (pages) => pages.filter((entry) => entry.id !== copy.id),
                    );
                  }}
                >
                  <Icon icon={Copy} size="sm" />
                </Button>
                <Button
                  variant="icon"
                  aria-label={`Remove ${page.title}`}
                  onClick={() => {
                    track(page.title || 'page', (state) => ({
                      ...state,
                      pages: insertAt(state.pages, pageIndex, page),
                    }));
                    commit({
                      ...form,
                      pages: form.pages.filter((_, index) => index !== pageIndex),
                    });
                  }}
                >
                  <Icon icon={Trash2} size="sm" />
                </Button>
              </>
            )}
          </div>
          <Field label="Introduction">
            {(control) => (
              <Textarea
                rows={3}
                {...control}
                value={page.description ?? ''}
                onChange={(event) => {
                  updatePage(pageIndex, { description: event.target.value || null });
                }}
              />
            )}
          </Field>
          {page.visibleWhen.length === 0 ? null : (
            <button
              type="button"
              className="min-h-8 self-start rounded-md border border-divider px-2 text-left any-pointer-coarse:min-h-11"
              title="Change when this page shows"
              onClick={(event) => {
                event.currentTarget
                  .closest('[data-page]')
                  ?.querySelector<HTMLElement>('select[aria-label="Page condition field"]')
                  ?.focus();
              }}
            >
              <Text variant="note" as="span" className="wrap-anywhere">
                Shown when{' '}
                {conditionsText(
                  page.visibleWhen,
                  form.pages
                    .slice(0, pageIndex)
                    .flatMap((entry) => entry.blocks)
                    .filter((entry) => entry.kind === 'field'),
                )}
              </Text>
            </button>
          )}
          <PageConditions
            conditions={page.visibleWhen}
            schema={schema}
            earlier={form.pages
              .slice(0, pageIndex)
              .flatMap((entry) => entry.blocks)
              .filter((entry) => entry.kind === 'field')}
            onChange={(visibleWhen) => {
              updatePage(pageIndex, { visibleWhen });
            }}
          />

          {page.blocks.map((block, blockIndex) => (
            <BlockEditor
              key={block.id}
              block={block}
              schema={schema}
              earlier={form.pages
                .slice(0, pageIndex)
                .flatMap((entry) => entry.blocks)
                .concat(page.blocks.slice(0, blockIndex))
                .filter((entry) => entry.kind === 'field')}
              onChange={(next) => {
                updatePage(pageIndex, {
                  blocks: page.blocks.map((entry, index) => (index === blockIndex ? next : entry)),
                });
              }}
              onRemove={() => {
                // Matched by page id so an undo after pages moved still lands on the right page.
                track(block.text || 'block', (state) => ({
                  ...state,
                  pages: state.pages.map((entry) =>
                    entry.id === page.id
                      ? { ...entry, blocks: insertAt(entry.blocks, blockIndex, block) }
                      : entry,
                  ),
                }));
                updatePage(pageIndex, {
                  blocks: page.blocks.filter((_, index) => index !== blockIndex),
                });
              }}
              onMove={(by) => {
                moveBlockTo(block.id, page.id, blockIndex + (by === 1 ? 2 : -1));
              }}
              canMoveUp={blockIndex > 0}
              canMoveDown={blockIndex < page.blocks.length - 1}
              onDuplicate={() => {
                const copy = duplicateBlock(block);
                rearrange(
                  `Duplicated ${block.text}`,
                  form.pages.map((entry) =>
                    entry.id === page.id
                      ? {
                          ...entry,
                          blocks: [
                            ...page.blocks.slice(0, blockIndex + 1),
                            copy,
                            ...page.blocks.slice(blockIndex + 1),
                          ],
                        }
                      : entry,
                  ),
                  (pages) =>
                    pages.map((entry) => ({
                      ...entry,
                      blocks: entry.blocks.filter((candidate) => candidate.id !== copy.id),
                    })),
                );
              }}
              grip={
                <Grip
                  label={`Drag ${block.text} to reorder`}
                  onDragStart={() => {
                    setDragged({ kind: 'block', id: block.id });
                  }}
                  onDragEnd={() => {
                    setDragged(null);
                  }}
                />
              }
              rowProps={{
                onDragOver: (event) => {
                  if (dragged?.kind === 'block') event.preventDefault();
                },
                onDrop: (event) => {
                  if (dragged?.kind !== 'block') return;
                  dropOn(event, (after) => {
                    moveBlockTo(dragged.id, page.id, blockIndex + (after ? 1 : 0));
                  });
                },
              }}
            />
          ))}

          <div className="flex flex-wrap gap-2">
            {(['field', 'heading', 'paragraph'] as const).map((kind) => (
              <Button
                key={kind}
                variant="secondary"
                onClick={() => {
                  const id = `block-${crypto.randomUUID()}`;
                  updatePage(pageIndex, {
                    blocks: [
                      ...page.blocks,
                      {
                        id,
                        kind,
                        propertyKey: kind === 'field' ? (schema[0]?.key ?? null) : null,
                        text:
                          kind === 'field'
                            ? (schema[0]?.label ?? 'Question')
                            : kind === 'heading'
                              ? 'Section heading'
                              : 'Helpful context',
                        help: null,
                        required: false,
                        identityRole: null,
                        visibleWhen: [],
                      },
                    ],
                  });
                }}
              >
                <Icon icon={Plus} size="sm" /> Add {kind}
              </Button>
            ))}
          </div>
        </div>
      ))}

      <Button
        variant="secondary"
        className="self-start"
        onClick={() => {
          commit({
            ...form,
            pages: [
              ...form.pages,
              {
                id: `page-${crypto.randomUUID()}`,
                title: `Page ${String(form.pages.length + 1)}`,
                description: null,
                visibleWhen: [],
                blocks: [],
              },
            ],
          });
        }}
      >
        <Icon icon={Plus} size="sm" /> Add page
      </Button>

      <div className="grid min-w-0 grid-cols-1 gap-2 @xl:grid-cols-2">
        <Field label="Response title">
          {(control) => (
            <Select
              {...control}
              value={form.titleMode === 'field' ? (form.titleFieldBlockId ?? '') : ''}
              onChange={(event) => {
                commit({
                  ...form,
                  titleMode: event.target.value ? 'field' : 'generated',
                  titleFieldBlockId: event.target.value || null,
                });
              }}
            >
              <option value="">Generate from form and time</option>
              {fields.map((field) => (
                <option key={field.id} value={field.id}>
                  Use “{field.text}”
                </option>
              ))}
            </Select>
          )}
        </Field>
        <Field label="Confirmation heading">
          {(control) => (
            <Input
              {...control}
              value={form.confirmationTitle}
              onChange={(event) => {
                commit({ ...form, confirmationTitle: event.target.value });
              }}
            />
          )}
        </Field>
      </div>
      <Field label="Confirmation message">
        {(control) => (
          <Textarea
            rows={3}
            {...control}
            value={form.confirmationMessage}
            onChange={(event) => {
              commit({ ...form, confirmationMessage: event.target.value });
            }}
          />
        )}
      </Field>
      {showPublishing ? (
        <PublishingControls key={String(itemId) + '/' + viewId} itemId={itemId} viewId={viewId} />
      ) : null}
    </section>
  );
}
