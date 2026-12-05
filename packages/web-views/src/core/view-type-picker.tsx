import { Input, Listbox, Popover, useListbox, type ListboxOption } from '@nix/ui';
import { LayoutGrid } from 'lucide-react';
import { useState, type ComponentProps, type ReactNode } from 'react';

import { RECIPE_GROUPS, STRUCTURED_RECIPES, type StructuredRecipe } from '@nix/structure-spec';
import { findViewKind } from './view-kinds';

/** One row per view kind a person can add: the first recipe of each kind, as the old menu listed. */
const ADDABLE = STRUCTURED_RECIPES.filter(
  (recipe, index, all) =>
    all.findIndex((candidate) => candidate.viewKind === recipe.viewKind) === index,
).sort((a, b) => RECIPE_GROUPS.indexOf(a.group) - RECIPE_GROUPS.indexOf(b.group));

/**
 * The items that match, best first: label prefix, then label contains, then any other text
 * (detail, group, keywords) contains. An empty query keeps every item in its given order.
 * Shared by the view picker and the new-item dialog so both rank the same way.
 */
export function searchRanked<T>(
  items: readonly T[],
  text: string,
  fields: (item: T) => { readonly label: string; readonly rest: readonly string[] },
): readonly T[] {
  const query = text.trim().toLowerCase();
  if (query === '') return items;
  return items
    .flatMap((item) => {
      const { label, rest } = fields(item);
      const lower = label.toLowerCase();
      const score = lower.startsWith(query)
        ? 0
        : lower.includes(query)
          ? 1
          : rest.some((part) => part.toLowerCase().includes(query))
            ? 2
            : null;
      return score === null ? [] : [{ item, score }];
    })
    .sort((a, b) => a.score - b.score)
    .map((entry) => entry.item);
}

/** What a recipe is searched by: its label, then its detail, group and keywords. */
export const recipeFields = (
  recipe: StructuredRecipe,
): { readonly label: string; readonly rest: readonly string[] } => ({
  label: recipe.label,
  rest: [recipe.detail, recipe.group, ...(recipe.keywords ?? [])],
});

/** The recipes that match, in the order the picker shows them. Exported for tests. */
export function searchViewRecipes(text: string): readonly StructuredRecipe[] {
  return searchRanked(ADDABLE, text, recipeFields);
}

export interface ViewTypePickerProps {
  /** Renders the trigger; spread the argument onto a `<Button>`. */
  readonly trigger: ComponentProps<typeof Popover>['trigger'];
  readonly onChoose: (recipe: StructuredRecipe) => void;
}

/**
 * Searchable choice of a view type: the one way to add a view, from the switcher and from settings.
 * A popover on wide screens and a bottom sheet on a phone, as `<Popover>` places itself.
 */
export function ViewTypePicker({ trigger, onChoose }: ViewTypePickerProps): ReactNode {
  return (
    <Popover label="Add view" trigger={trigger} className="w-[min(28rem,calc(100vw-16px))]">
      {({ close }) => (
        <PickerBody
          onChoose={(recipe) => {
            close();
            onChoose(recipe);
          }}
        />
      )}
    </Popover>
  );
}

function PickerBody({
  onChoose,
}: {
  readonly onChoose: (recipe: StructuredRecipe) => void;
}): ReactNode {
  const [query, setQuery] = useState('');
  const recipes = searchViewRecipes(query);
  const searching = query.trim() !== '';
  const options: ListboxOption[] = recipes.map((recipe) => ({
    id: recipe.id,
    label: recipe.label,
    hint: recipe.detail,
    icon: findViewKind(recipe.viewKind)?.icon ?? LayoutGrid,
    ...(searching ? {} : { group: recipe.group }),
  }));
  const listbox = useListbox(options, (option) => {
    const recipe = recipes.find((candidate) => candidate.id === option.id);
    if (recipe !== undefined) onChoose(recipe);
  });

  return (
    <>
      <Input
        role="combobox"
        aria-expanded={listbox.expanded}
        aria-autocomplete="list"
        autoComplete="off"
        aria-controls={listbox.id}
        aria-activedescendant={listbox.activeOptionId}
        aria-label="Search views"
        placeholder="Search views"
        value={query}
        onChange={(event) => {
          setQuery(event.target.value);
        }}
        onKeyDown={(event) => {
          listbox.onKeyDown(event);
        }}
      />
      <Listbox
        label="Views"
        options={options}
        controller={listbox}
        emptyMessage={`No view matches "${query.trim()}"`}
        className="max-h-80 overflow-y-auto"
      />
    </>
  );
}
