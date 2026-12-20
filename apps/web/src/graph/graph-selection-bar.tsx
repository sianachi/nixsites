import type { GraphLink, GraphNode } from '@nix/api-client';
import { Button, Input, Select, Text } from '@nix/ui';
import { useEffect, useMemo, useRef, type ReactElement } from 'react';

/** What a body kind is called in the legend, the filter and here. */
export function kindLabel(type: string): string {
  return type.length === 0 ? 'Unknown' : `${type.charAt(0).toUpperCase()}${type.slice(1)}`;
}

function titleOf(node: GraphNode): string {
  return node.title !== null && node.title.trim().length > 0 ? node.title : 'Untitled';
}

/** Every item a move of `node` could not land on: itself and anything beneath it. */
function withDescendants(node: GraphNode, nodes: readonly GraphNode[]): Set<string> {
  const parentOf = new Map(nodes.map((candidate) => [candidate.id, candidate.parentId]));
  const excluded = new Set([node.id]);
  for (const candidate of nodes) {
    const seen = new Set<string>();
    for (
      let above = parentOf.get(candidate.id);
      above !== null && above !== undefined && !seen.has(above);
      above = parentOf.get(above)
    ) {
      if (above === node.id) {
        excluded.add(candidate.id);
        break;
      }
      seen.add(above);
    }
  }
  return excluded;
}

/**
 * The selected node's actions as ordinary controls: open, focus, move into, link to.
 *
 * The same moves and links a drag makes, for anyone who cannot or would rather not drag (touch,
 * keyboard, a trackpad). Its choices are built only while a node is selected, so a large graph
 * pays for them once per selection rather than per node drawn.
 */
export function GraphSelectionBar({
  node,
  nodes,
  links,
  onOpen,
  onFocus,
  onMove,
  onLink,
  onAddLinked,
  renaming = false,
  onRename,
  anyItemLinks = false,
  pinned = false,
  onUnpin,
  connections = false,
  onJump,
  onRemoveLink,
  onClose,
}: {
  readonly node: GraphNode;
  readonly nodes: readonly GraphNode[];
  readonly links: readonly GraphLink[];
  readonly onOpen: (itemId: string) => void;
  readonly onFocus?: ((itemId: string) => void) | undefined;
  readonly onMove?: ((itemId: string, parentId: string) => void) | undefined;
  readonly onLink?: ((sourceId: string, targetId: string) => void) | undefined;

  /** Makes a new note linked from this one, placed beside it. */
  readonly onAddLinked?: ((itemId: string) => void) | undefined;

  /** Whether this node's title is being typed now: a field replaces the name until Enter or Escape. */
  readonly renaming?: boolean;
  readonly onRename?: ((itemId: string, title: string | null) => void) | undefined;

  /** Whether any item can hold a link, not only a note (item references rather than note text). */
  readonly anyItemLinks?: boolean;
  readonly pinned?: boolean;
  readonly onUnpin?: ((itemId: string) => void) | undefined;

  /** Lists what this item links to and is linked from; a row jumps to that item. */
  readonly connections?: boolean;
  readonly onJump?: ((itemId: string) => void) | undefined;
  readonly onRemoveLink?:
    ((sourceId: string, targetId: string, referenceId: string) => void) | undefined;
  readonly onClose: () => void;
}): ReactElement {
  const moveTargets = useMemo(() => {
    const excluded = withDescendants(node, nodes);
    return nodes.filter(
      (candidate) => !excluded.has(candidate.id) && candidate.id !== node.parentId,
    );
  }, [node, nodes]);
  const linkTargets = useMemo(() => {
    const linked = new Set(
      links.flatMap((link) =>
        link.sourceId === node.id
          ? [link.targetId]
          : link.targetId === node.id
            ? [link.sourceId]
            : [],
      ),
    );
    return nodes.filter((candidate) => candidate.id !== node.id && !linked.has(candidate.id));
  }, [node, nodes, links]);
  const option = (candidate: GraphNode): ReactElement => (
    <option key={candidate.id} value={candidate.id}>
      {`${titleOf(candidate)} (${kindLabel(candidate.type)})`}
    </option>
  );

  // Focused on arrival, as the create fields do: it appears because it was asked for.
  const nameRef = useRef<HTMLInputElement>(null);
  const done = useRef(false);
  useEffect(() => {
    if (renaming) {
      done.current = false;
      nameRef.current?.focus();
      nameRef.current?.select();
    }
  }, [renaming]);
  const finish = (title: string | null): void => {
    if (done.current) return;
    done.current = true;
    onRename?.(node.id, title);
  };

  return (
    <div
      role="region"
      aria-label="Selected item"
      className="sticky bottom-0 z-10 flex flex-col gap-2 rounded-md border border-divider bg-background p-3"
    >
      <div className="flex flex-wrap items-center gap-2">
        {renaming ? (
          <Input
            ref={nameRef}
            aria-label="Note name"
            defaultValue={titleOf(node)}
            className="min-w-0 text-sm"
            onKeyDown={(event) => {
              if (event.key === 'Enter') {
                event.preventDefault();
                finish(event.currentTarget.value.trim() || null);
              } else if (event.key === 'Escape') {
                event.preventDefault();
                finish(null);
              }
            }}
            onBlur={(event) => {
              finish(event.currentTarget.value.trim() || null);
            }}
          />
        ) : (
          <Text as="span" variant="note" className="min-w-0 break-all">
            {titleOf(node)}
          </Text>
        )}
        <Text as="span" variant="caption" tone="muted">
          {kindLabel(node.type)}
        </Text>
        <Button
          variant="secondary"
          onClick={() => {
            onOpen(node.id);
          }}
        >
          Open
        </Button>
        {onFocus !== undefined && (
          <Button
            variant="subtle"
            onClick={() => {
              onFocus(node.id);
            }}
          >
            Focus connections
          </Button>
        )}
        {onAddLinked !== undefined && (
          <Button
            variant="subtle"
            onClick={() => {
              onAddLinked(node.id);
            }}
          >
            Add linked note
          </Button>
        )}
        {pinned && onUnpin !== undefined && (
          <Button
            variant="subtle"
            onClick={() => {
              onUnpin(node.id);
            }}
          >
            Unpin
          </Button>
        )}
        <Button variant="subtle" onClick={onClose}>
          Deselect
        </Button>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        {onMove !== undefined && (
          <Select
            aria-label="Move into"
            value=""
            onChange={(event) => {
              if (event.target.value !== '') onMove(node.id, event.target.value);
            }}
          >
            <option value="">Move into...</option>
            {moveTargets.map(option)}
          </Select>
        )}
        {onLink !== undefined &&
          (node.type === 'note' || anyItemLinks ? (
            <Select
              aria-label="Link to"
              value=""
              onChange={(event) => {
                if (event.target.value !== '') onLink(node.id, event.target.value);
              }}
            >
              <option value="">Link to...</option>
              {linkTargets.map(option)}
            </Select>
          ) : (
            <Text as="span" variant="caption" tone="muted">
              Only a note can hold a link.
            </Text>
          ))}
      </div>
      {connections && (
        <div className="flex flex-wrap gap-x-6 gap-y-2">
          <ConnectionList
            heading="Links to"
            nodes={nodes}
            links={links.filter((link) => link.sourceId === node.id)}
            outgoing
            onJump={onJump}
            onRemoveLink={onRemoveLink}
          />
          <ConnectionList
            heading="Linked from"
            nodes={nodes}
            links={links.filter((link) => link.targetId === node.id)}
            outgoing={false}
            onJump={onJump}
            onRemoveLink={onRemoveLink}
          />
        </div>
      )}
    </div>
  );
}

/** One direction of the selected item's links: a jump per neighbour, and Remove for references. */
function ConnectionList({
  heading,
  nodes,
  links,
  outgoing,
  onJump,
  onRemoveLink,
}: {
  readonly heading: string;
  readonly nodes: readonly GraphNode[];
  readonly links: readonly GraphLink[];
  readonly outgoing: boolean;
  readonly onJump: ((itemId: string) => void) | undefined;
  readonly onRemoveLink:
    ((sourceId: string, targetId: string, referenceId: string) => void) | undefined;
}): ReactElement {
  return (
    <div role="group" aria-label={heading} className="flex min-w-0 flex-col gap-1">
      <Text as="span" variant="caption" tone="muted">
        {`${heading} (${String(links.length)})`}
      </Text>
      {links.length === 0 && (
        <Text as="span" variant="caption" tone="muted">
          None
        </Text>
      )}
      {links.map((link) => {
        const otherId = outgoing ? link.targetId : link.sourceId;
        const other = nodes.find((candidate) => candidate.id === otherId);
        const name = other === undefined ? 'Untitled' : titleOf(other);
        return (
          <div
            key={`${link.sourceId}:${link.targetId}:${link.kind}`}
            className="flex items-center gap-1"
          >
            <Button
              variant="ghost"
              className="min-w-0 max-w-full"
              onClick={() => {
                onJump?.(otherId);
              }}
            >
              <span className="truncate">{name}</span>
            </Button>
            {link.kind === 'link' && (
              <Text as="span" variant="caption" tone="muted">
                in text
              </Text>
            )}
            {link.kind === 'reference' &&
              link.referenceId !== null &&
              onRemoveLink !== undefined && (
                <Button
                  variant="subtle"
                  aria-label={`Remove link ${outgoing ? 'to' : 'from'} ${name}`}
                  onClick={() => {
                    onRemoveLink(link.sourceId, link.targetId, link.referenceId ?? '');
                  }}
                >
                  Remove
                </Button>
              )}
          </div>
        );
      })}
    </div>
  );
}

/**
 * A picked link and what can be done to it.
 *
 * A link made as an item reference can be removed here. Every other link is written in its note's
 * text, which is the only place it can change, so the way there is offered instead.
 */
export function GraphEdgeBar({
  source,
  target,
  removable,
  onRemove,
  onOpen,
  onClose,
}: {
  readonly source: GraphNode | undefined;
  readonly target: GraphNode | undefined;
  readonly removable: boolean;
  readonly onRemove: () => void;
  readonly onOpen: (itemId: string) => void;
  readonly onClose: () => void;
}): ReactElement {
  return (
    <div
      role="region"
      aria-label="Selected link"
      className="sticky bottom-0 z-10 flex flex-wrap items-center gap-2 rounded-md border border-divider bg-background p-3"
    >
      <Text as="span" variant="note" className="min-w-0 break-all">
        {`${source === undefined ? 'Untitled' : titleOf(source)} links to ${target === undefined ? 'Untitled' : titleOf(target)}`}
      </Text>
      {removable ? (
        <Button variant="secondary" onClick={onRemove}>
          Remove link
        </Button>
      ) : (
        <>
          <Text as="span" variant="caption" tone="muted">
            This link is in the note&apos;s text.
          </Text>
          {source !== undefined && (
            <Button
              variant="secondary"
              onClick={() => {
                onOpen(source.id);
              }}
            >
              {`Open ${titleOf(source)}`}
            </Button>
          )}
        </>
      )}
      <Button variant="subtle" onClick={onClose}>
        Deselect
      </Button>
    </div>
  );
}
