import { Text, cn, focusRing } from '@nix/ui';
import type { ReactNode } from 'react';

import { PropertyPanel } from '@nix/web-collections/properties/property-panel';
import {
  ShownItems,
  useOptionalItemSelection,
} from '@nix/web-collections/core/item-selection-context';
import { useViewState } from '@nix/web-collections/core/view-state';
import { CreateItemControl } from '../core/create-item-control';
import { drawable, useViewChrome } from '../core/view-chrome';
import { SelectCheckbox } from '../core/select-checkbox';
import type { ViewRendererProps } from '../core/view-kinds';

/**
 * The properties view: one card per subitem, its title above every one of its properties as an
 * editable field. The fields are the item panel's own, so an edit here saves exactly as it does
 * there. Never undrawable: with no schema a card is a title and a note saying there is nothing to fill in.
 * shortcut: no grouping, selection or paging beyond what the view chrome gives, add them when asked.
 */
export function PropertiesView(props: ViewRendererProps): ReactNode {
  const { container, view, onOpen } = props;
  const viewState = useViewState();
  const selection = useOptionalItemSelection();
  const properties = container.schema?.properties ?? [];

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

  return (
    <div className="flex flex-col gap-3">
      <ShownItems ids={chrome.items.map((item) => item.id)} />
      {chrome.notice}
      <ul className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        {chrome.items.map((item) => (
          <li
            key={item.id}
            className={cn(
              'group flex flex-col gap-3 rounded-md border border-divider bg-surface p-3',
              selection?.selected.has(item.id) === true &&
                'bg-accent/10 outline-2 -outline-offset-2 outline-accent',
            )}
          >
            <div className="flex items-start gap-2">
              <SelectCheckbox item={item} />
              <button
                type="button"
                onClick={() => {
                  onOpen(item.id);
                }}
                className={`w-fit text-left hover:underline pointer-coarse:min-h-(--control-lg) ${focusRing}`}
              >
                <Text variant="h6" as="span">
                  {item.title === '' ? 'Untitled' : item.title}
                </Text>
              </button>
            </div>
            <PropertyPanel
              item={item}
              properties={properties}
              onChange={(changes) => container.setProperties(item.id, changes)}
              disabled={container.locked}
            />
          </li>
        ))}
      </ul>
    </div>
  );
}
