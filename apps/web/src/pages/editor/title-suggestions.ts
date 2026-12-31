import { items, type NixClient } from '@nix/api-client';
import type { UndoApi } from '@nix/ui';
import { create } from 'zustand';

import {
  askInline,
  checkTitle,
  TITLE_INSTRUCTION,
} from '@nix/web-editor/editor/inline-ai/inline-suggestion';
import { undoTreeChange } from '../../items/undo-tree-change';
import { publishNotice } from '@nix/web-foundation/lib/notices';
import { readDismissals, rememberDismissal } from '@nix/web-foundation/lib/suggestion-dismissals';
import { useTitleSuggestionPreference } from '@nix/web-foundation/lib/suggestion-preferences';

/**
 * The title a model proposed for an untitled item when its owner left it, kept for this session so
 * it is waiting under the title when they come back. Only a proposal: nothing is renamed until
 * somebody presses Use, from the hint under the title or from the notice.
 */

/** A new note arrives called "Untitled note"; an empty title shows as "Untitled". The header's own test. */
export function isUntitled(title: string): boolean {
  return title.trim() === '' || title.startsWith('Untitled');
}

/** A note's words before an automatic title is worth asking for, and a collection's children. */
export const MIN_WORDS = 30;
export const MIN_CHILDREN = 3;

/** A proposed title, and the placeholder title the item had when it was asked for. */
export interface TitleOffer {
  readonly title: string;
  readonly asked: string;
}

export const useTitleOffers = create<{
  readonly offers: Readonly<Record<string, TitleOffer>>;
}>(() => ({
  offers: {},
}));

export function clearTitleOffer(itemId: string): void {
  useTitleOffers.setState(({ offers }) => ({
    offers: Object.fromEntries(Object.entries(offers).filter(([id]) => id !== itemId)),
  }));
}

/** How many open panes show each item: a result that finds none is told by notice instead. */
const open = new Map<string, number>();

export function trackOpen(itemId: string): () => void {
  open.set(itemId, (open.get(itemId) ?? 0) + 1);
  return () => {
    open.set(itemId, (open.get(itemId) ?? 1) - 1);
  };
}

// At most one automatic request in flight, across every item.
let asking = false;

/** What applying a suggested title needs: the tree's rename, which says when Core refused, and undo. */
export interface TitleApply {
  readonly rename: (itemId: string, title: string) => Promise<{ readonly refusal: string | null }>;
  readonly undo: UndoApi;
}

export interface AutoTitle extends TitleApply {
  readonly client: NixClient;
  readonly workspaceId: string;
  readonly itemId: string;
  readonly title: string;
  readonly material: string;
}

/**
 * Renames and records the undo; the one place a suggested title is applied. Answers whether the
 * rename happened: a refusal is said in words and nothing is recorded, so the suggestion stays a
 * suggestion.
 */
export async function applyTitle(
  { rename, undo }: TitleApply,
  itemId: string,
  from: string,
  to: string,
): Promise<boolean> {
  const { refusal } = await rename(itemId, to);
  if (refusal !== null) {
    publishNotice({
      key: `title-suggestion:${itemId}`,
      message: `The title was not changed. ${refusal}`,
    });
    return false;
  }
  undo.push(`Renamed "${from}" to "${to}"`, () => undoTreeChange(rename(itemId, from)));
  clearTitleOffer(itemId);
  return true;
}

/**
 * Use for the automatic offer, from the hint under the title or from the notice. The offer was
 * made for a placeholder title, so it is applied only while Core still has that title: an item
 * renamed since, here or on another device, keeps its name and the person is told why.
 */
export async function acceptTitleOffer(
  deps: TitleApply & { readonly client: NixClient },
  itemId: string,
): Promise<void> {
  const offer = useTitleOffers.getState().offers[itemId];
  // Gone if it was used or dismissed in the meantime.
  if (offer === undefined) return;
  let current: string;
  try {
    current = (await deps.client.query(items.itemById(itemId), { forceRefresh: true })).title;
  } catch {
    publishNotice({
      key: `title-suggestion:${itemId}`,
      message:
        'The title was not changed: the item could not be checked first. Try again when you are connected.',
    });
    return;
  }
  if (current !== offer.asked) {
    clearTitleOffer(itemId);
    publishNotice({
      key: `title-suggestion:${itemId}`,
      message: `The title was not changed: this item has been renamed to “${current}” since “${offer.title}” was suggested.`,
    });
    return;
  }
  await applyTitle(deps, itemId, current, offer.title);
}

/**
 * Asks once for a title for an item that was left untitled. Every refusal is silent: this is a
 * favour nobody asked for in that moment, so it never interrupts with an error or a prompt.
 *
 * Remembered per device (the dismissals store, so sign-out clears it) once the model has answered,
 * usable or not: a request Core refused cost nothing and is worth another try on the next leave.
 */
export function askTitleOnLeave(ask: AutoTitle): void {
  const key = `title:${ask.workspaceId}:${ask.itemId}`;
  if (
    asking ||
    !navigator.onLine ||
    useTitleSuggestionPreference.getState().setting === 'off' ||
    readDismissals().has(key) ||
    useTitleOffers.getState().offers[ask.itemId] !== undefined
  )
    return;
  asking = true;
  askInline(
    ask.client,
    {
      workspaceId: ask.workspaceId,
      itemId: ask.itemId,
      instruction: TITLE_INSTRUCTION,
      material: ask.material,
    },
    new AbortController().signal,
  )
    .then((text) => {
      // An answer was paid for, usable or not: asking again on every later blur would spend again.
      rememberDismissal(key);
      const checked = checkTitle(text, ask.title);
      if (checked.kind !== 'ok') return;
      useTitleOffers.setState(({ offers }) => ({
        offers: { ...offers, [ask.itemId]: { title: checked.title, asked: ask.title } },
      }));
      if ((open.get(ask.itemId) ?? 0) > 0) return;
      publishNotice({
        key: `title-suggestion:${ask.itemId}`,
        message: `Name “${ask.title}” as “${checked.title}”?`,
        action: {
          label: 'Use',
          onAction: () => {
            void acceptTitleOffer(ask, ask.itemId);
          },
        },
      });
    })
    // Silent by design, whatever the reason: consent, budget, offline, a locked or busy item.
    .catch(() => undefined)
    .finally(() => {
      asking = false;
    });
}

const MATERIAL_CHARS = 8_000;

/** The part of a child a title is suggested from. */
export interface TitleChild {
  readonly title: string;
  readonly settings?: { readonly withholdFromPets?: boolean } | undefined;
}

/**
 * What a title is suggested from: a note's text, otherwise the titles of what is inside the item
 * and its own plain properties. Already in hand on the item page, so no request is made for it.
 */
export function titleMaterial(
  text: string | null,
  children: readonly TitleChild[],
  properties: Readonly<Record<string, unknown>> | undefined,
): string {
  if (text !== null && text.trim() !== '') return text.slice(0, MATERIAL_CHARS);
  // An item withheld from pets is never a model input, its title included.
  const inside = children
    .filter((child) => child.settings?.withholdFromPets !== true)
    .slice(0, 100)
    .map(({ title }) => `- ${title}`);
  const own = Object.entries(properties ?? {})
    .filter(
      ([key, value]) =>
        !key.startsWith('$') &&
        key !== 'title' &&
        ['string', 'number', 'boolean'].includes(typeof value),
    )
    .slice(0, 20)
    .map(([key, value]) => `${key}: ${String(value)}`);
  return [
    inside.length === 0 ? '' : `Items inside:\n${inside.join('\n')}`,
    own.length === 0 ? '' : `Properties:\n${own.join('\n')}`,
  ]
    .filter((part) => part !== '')
    .join('\n\n')
    .slice(0, MATERIAL_CHARS);
}

/** Whether an untitled item has enough in it to be worth naming: about a paragraph, or a few children. */
export function worthNaming(text: string | null, childCount: number): boolean {
  return (
    childCount >= MIN_CHILDREN ||
    (text !== null && text.split(/\s+/u).filter((word) => word !== '').length >= MIN_WORDS)
  );
}
