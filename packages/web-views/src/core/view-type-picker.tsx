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

/** Label prefix first, then label contains, then detail, group or keyword contains; null for no match. */
function rank(recipe: StructuredRecipe, query: string): number | null {
  const label = recipe.label.toLowerCase();
  if (label.startsWith(query)) return 0;
  if (label.includes(query)) return 1;
  const rest = [recipe.detail, recipe.group, ...(recipe.keywords ?? [])];
  return rest.some((text) => text.toLowerCase().includes(query)) ? 2 : null;
}

/** The recipes that match, in the order the picker shows them. Exported for tests. */
export function searchViewRecipes(text: string): readonly StructuredRecipe[] {
  const query = text.trim().toLowerCase();
  if (query === '') return ADDABLE;
  return ADDABLE.flatMap((recipe) => {
    const score = rank(recipe, query);
    return score === null ? [] : [{ recipe, score }];
  })
    .sort((a, b) => a.score - b.score)
    .map((entry) => entry.recipe);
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
