import { Button, Dialog, Icon, Text, cn } from '@nix/ui';
import { ArrowDown, ArrowUp, GripVertical, type LucideIcon } from 'lucide-react';
import { createContext, useContext, useState, type ReactNode } from 'react';
import { z } from 'zod';
import { browserStorage, readStoredJson } from '@nix/web-foundation/lib/browser-storage';
import { writeStored } from '@nix/web-foundation/lib/stored-setting';
import { publishNotice } from '@nix/web-foundation/lib/notices';
import { useSessionStore } from '@nix/web-foundation/lib/session-store';
import { DemoContext } from '../demo/demo-context';

const sections = ['Shortcuts', 'Pinned', 'Explorer'] as const;
const schema = z.object({
  sections: z
    .array(z.enum(sections))
    .length(3)
    .refine((ids) => new Set(ids).size === 3),
  shortcuts: z.array(z.string()),
});
type Layout = z.infer<typeof schema>;
const defaults: Layout = { sections: [...sections], shortcuts: [] };

export const SidebarOrder = createContext<{ layout: Layout; save: (layout: Layout) => void }>({
  layout: defaults,
  save: () => undefined,
});

export function SidebarOrderProvider({
  workspaceId,
  children,
}: {
  readonly workspaceId: string;
  readonly children: ReactNode;
}): ReactNode {
  const demo = useContext(DemoContext);
  const subject = useSessionStore((state) => state.profile?.subject);
  const key =
    demo || !subject ? null : `nix.sidebar-order.${encodeURIComponent(subject)}:${workspaceId}`;
  const [layout, setLayout] = useState(() =>
    key ? readStoredJson(browserStorage(), key, schema, defaults) : defaults,
  );
  function save(next: Layout): void {
    setLayout(next);
    if (key && !writeStored(key, JSON.stringify(next))) {
      publishNotice({
        key: 'sidebar-order',
        message: 'Sidebar order changed for this session. Browser storage is unavailable.',
      });
    }
  }
  return <SidebarOrder value={{ layout, save }}>{children}</SidebarOrder>;
}

export function moveRow<T>(rows: readonly T[], from: number, to: number): T[] {
  const next = [...rows];
  const row = next[from];
  if (row !== undefined && to >= 0 && to < next.length) {
    next.splice(from, 1);
    next.splice(to, 0, row);
  }
  return next;
}

// Preserve the positions of hidden destinations when only the visible ones are rearranged.
export function reorderedShortcuts(layout: Layout, visible: string[]): Layout {
  const previous = [...new Set([...layout.shortcuts, ...visible])];
  const shown = new Set(visible);
  let index = 0;
  return {
    ...layout,
    shortcuts: previous.map((id) => (shown.has(id) ? (visible[index++] ?? id) : id)),
  };
}

interface Row {
  readonly id: string;
  readonly label: string;
  readonly icon?: LucideIcon;
}

function OrderList({
  label,
  rows,
  move,
}: {
  readonly label: string;
  readonly rows: readonly Row[];
  readonly move: (from: number, to: number) => void;
}): ReactNode {
  const [drag, setDrag] = useState<{ from: number; to: number } | null>(null);
  const [announcement, setAnnouncement] = useState('');
  function place(from: number, to: number): void {
    if (from === to) return;
    move(from, to);
    setAnnouncement(
      `${rows[from]?.label ?? ''} moved to position ${String(to + 1)} of ${String(rows.length)}.`,
    );
  }
  return (
    <div className="flex shrink-0 flex-col gap-1">
      <Text as="h3" variant="kicker" tone="muted">
        {label}
      </Text>
      <ol aria-label={label} className="flex flex-col gap-1">
        {rows.map(({ id, label: name, icon }, index) => (
          <li
            key={id}
            className={cn(
              'flex items-center gap-1 rounded-md border border-divider bg-surface pr-1',
              drag?.from === index && 'opacity-50',
              drag?.to === index &&
                drag.from !== index &&
                (drag.from < index ? 'border-b-accent' : 'border-t-accent'),
            )}
          >
            <div
              className="flex min-h-(--control-lg) min-w-0 flex-1 cursor-grab select-none items-center gap-2 pl-3 active:cursor-grabbing"
              onPointerDown={(event) => {
                if (!event.isPrimary || event.button !== 0) return;
                if (
                  event.pointerType === 'touch' &&
                  !(event.target instanceof Element && event.target.closest('[data-grip]'))
                )
                  return;
                event.currentTarget.setPointerCapture(event.pointerId);
                setDrag({ from: index, to: index });
              }}
              onPointerMove={(event) => {
                if (!drag || !event.currentTarget.hasPointerCapture(event.pointerId)) return;
                const list = event.currentTarget.closest('ol');
                const target = document
                  .elementFromPoint(event.clientX, event.clientY)
                  ?.closest('li');
                const to =
                  list && target?.parentElement === list
                    ? Array.from(list.children).indexOf(target)
                    : index;
                if (to !== drag.to) setDrag({ ...drag, to });
              }}
              onPointerUp={() => {
                if (drag) place(drag.from, drag.to);
                setDrag(null);
              }}
              onLostPointerCapture={() => {
                setDrag(null);
              }}
            >
              <span
                data-grip=""
                className="-ml-3 flex size-(--control-lg) shrink-0 touch-none items-center justify-center text-muted"
              >
                <Icon icon={GripVertical} size="sm" />
              </span>
              {icon ? <Icon icon={icon} size="md" className="shrink-0" /> : null}
              <Text as="span" variant="bodySmall" truncate>
                {name}
              </Text>
            </div>
            <Button
              variant="icon"
              aria-label={`Move ${name} up`}
              disabled={index === 0}
              onClick={() => {
                place(index, index - 1);
              }}
            >
              <Icon icon={ArrowUp} size="sm" />
            </Button>
            <Button
              variant="icon"
              aria-label={`Move ${name} down`}
              disabled={index === rows.length - 1}
              onClick={() => {
                place(index, index + 1);
              }}
            >
              <Icon icon={ArrowDown} size="sm" />
            </Button>
          </li>
        ))}
      </ol>
      <span role="status" className="sr-only">
        {announcement}
      </span>
    </div>
  );
}

export function ArrangeSidebar({
  shortcuts,
  onClose,
}: {
  readonly shortcuts: readonly Row[];
  readonly onClose: () => void;
}): ReactNode {
  const { layout, save } = useContext(SidebarOrder);
  const [draft, setDraft] = useState(layout);
  const ordered = inOrder(shortcuts, draft.shortcuts);
  return (
    <Dialog
      open
      title="Arrange sidebar"
      onClose={onClose}
      actions={
        <div className="flex w-full flex-wrap items-center justify-between gap-2">
          <Button
            variant="subtle"
            onClick={() => {
              setDraft(defaults);
            }}
          >
            Reset order
          </Button>
          <div className="flex items-center gap-1">
            <Button variant="subtle" onClick={onClose}>
              Cancel
            </Button>
            <Button
              variant="primary"
              onClick={() => {
                save(draft);
                onClose();
              }}
            >
              Save order
            </Button>
          </div>
        </div>
      }
    >
      <Text as="p" variant="note" tone="muted">
        Drag a handle or use the arrows. Changes apply to this workspace on this device.
      </Text>
      <OrderList
        label="Sections"
        rows={draft.sections.map((name) => ({ id: name, label: name }))}
        move={(from, to) => {
          setDraft({ ...draft, sections: moveRow(draft.sections, from, to) });
        }}
      />
      <OrderList
        label="Shortcuts"
        rows={ordered}
        move={(from, to) => {
          setDraft(
            reorderedShortcuts(
              draft,
              moveRow(ordered, from, to).map((row) => row.id),
            ),
          );
        }}
      />
    </Dialog>
  );
}

export function inOrder<T extends { readonly id: string }>(
  rows: readonly T[],
  order: readonly string[],
): T[] {
  const ranks = new Map(order.map((id, index) => [id, index]));
  return [...rows].sort(
    (a, b) => (ranks.get(a.id) ?? order.length) - (ranks.get(b.id) ?? order.length),
  );
}
