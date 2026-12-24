import { Button, Segmented, Text } from '@nix/ui';
import { useState, type ReactNode } from 'react';

import { accentPanel } from '../core/view-colour';
import {
  ShownItems,
  useOptionalItemSelection,
} from '@nix/web-collections/core/item-selection-context';
import { useViewState } from '@nix/web-collections/core/view-state';
import { CreateItemControl } from '../core/create-item-control';
import { drawable, useViewChrome } from '../core/view-chrome';
import type { ViewRendererProps } from '../core/view-kinds';
import { PropertiesCard } from './properties-card';
import { usePropertiesPrefs } from './properties-prefs';

/**
 * The properties view: one card per subitem, its title above every one of its properties as an
 * editable field. The fields are the item panel's own, so an edit here saves exactly as it does
 * there. Never undrawable: with no schema a card is a title and a note saying there is nothing to fill in.
 * Selection is the shared one: the checkbox feeds the same tray every selecting view uses.
 * shortcut: no grouping or paging beyond what the view chrome gives, add them when asked.
 */
export function PropertiesView(props: ViewRendererProps): ReactNode {
  const { container, view, onOpen } = props;
  const viewState = useViewState();
  const selection = useOptionalItemSelection();
  const properties = container.schema?.properties ?? [];
  const [prefs, setPrefs] = usePropertiesPrefs(view.id);
  const [position, setPosition] = useState(0);

  const chrome = useViewChrome({
    container,
    viewState,
    subject: 'these properties',
    drawable: drawable(null),
    emptyTitle: 'No subitems yet',
    emptyDetail: 'Items added to this one appear here with all of their properties.',
    emptyAction: <CreateItemControl label="Add the first item" onCreate={container.create} />,
    filtered: (total) => ({
      title: 'No items match the filters',
      detail: `This holds ${String(total)} ${total === 1 ? 'item' : 'items'}. The filters in the address are hiding ${total === 1 ? 'it' : 'all of them'}.`,
    }),
    savedRules: view.filters,
    view,
    sortBy: viewState.sortBy ?? view.sortBy,
    descending:
      viewState.sortBy === null ? view.sortDescending : viewState.direction === 'descending',
  });

  if (chrome.kind === 'chrome') return chrome.node;

  const total = chrome.items.length;
  const current = Math.min(position, total - 1);
  const shown = prefs.oneAtATime ? chrome.items.slice(current, current + 1) : chrome.items;

  return (
    <div className="flex flex-col gap-3">
      <ShownItems ids={chrome.items.map((item) => item.id)} />
      {chrome.notice}
      <div
        role="toolbar"
        aria-label="Properties view options"
        className="sticky top-0 z-10 flex flex-wrap items-center gap-x-3 gap-y-2 bg-background py-1"
      >
        <Segmented
          label="Layout"
          value={prefs.oneAtATime ? 'one' : 'all'}
          options={[
            { value: 'all', label: 'All cards' },
            { value: 'one', label: 'One at a time' },
          ]}
          onChange={(value) => {
            setPrefs({ oneAtATime: value === 'one' });
          }}
        />
        {prefs.oneAtATime ? (
          <div className="flex items-center gap-2">
            <Button
              variant="secondary"
              disabled={current <= 0}
              onClick={() => {
                setPosition(current - 1);
              }}
            >
              Previous
            </Button>
            <Button
              variant="secondary"
              disabled={current >= total - 1}
              onClick={() => {
                setPosition(current + 1);
              }}
            >
              Next
            </Button>
            <Text variant="note" tone="muted" aria-live="polite">
              {`${String(current + 1)} of ${String(total)}`}
            </Text>
          </div>
        ) : null}
        <Button
          variant="subtle"
          className="ml-auto"
          aria-pressed={prefs.hideEmpty}
          onClick={() => {
            setPrefs({ hideEmpty: !prefs.hideEmpty });
          }}
        >
          Hide empty fields
        </Button>
      </div>
      <ul
        className={`${accentPanel} grid grid-cols-1 gap-3 ${prefs.oneAtATime ? '' : 'sm:grid-cols-2'}`}
      >
        {shown.map((item) => (
          <PropertiesCard
            key={item.id}
            item={item}
            properties={properties}
            selected={selection?.selected.has(item.id) === true}
            locked={container.locked}
            hideEmpty={prefs.hideEmpty}
            grid={prefs.oneAtATime}
            onOpen={onOpen}
            setProperties={container.setProperties}
          />
        ))}
      </ul>
    </div>
  );
}
