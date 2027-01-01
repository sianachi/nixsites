import { Button, Icon, Input, Select, Text, cn, useUndo } from '@nix/ui';
import {
  ArrowDown,
  ArrowLeft,
  ArrowRight,
  ArrowUp,
  GripVertical,
  Link2,
  Pencil,
  Plus,
} from 'lucide-react';
import { useRef, useState, type PointerEvent, type ReactNode } from 'react';
import { useMediaQuery } from '@nix/web-foundation/layout/viewport';
import { selectedItem, newId, titleOf, useWorkspace, type Point } from './workspace';

function clamp(value: number, min: number): number {
  return Math.max(min, Math.min(100 - min, value));
}
function point(event: PointerEvent<SVGSVGElement>): Point {
  const bounds = event.currentTarget.getBoundingClientRect();
  return {
    x: ((event.clientX - bounds.left) / bounds.width) * 100,
    y: ((event.clientY - bounds.top) / bounds.height) * 100,
  };
}

/** Positions are percentages so the same drawing survives a phone rotation. */
export default function MapView(): ReactNode {
  const { space, act, open, change } = useWorkspace();
  const graph = space.view === 'Graph';
  const small = !useMediaQuery('(min-width: 768px)');
  const width = small ? 320 : 700;
  const height = small ? 420 : 360;
  const card = small ? 108 : 152;
  const undo = useUndo();
  const [selected, setSelected] = useState(graph ? space.active : '0');
  const [mode, setMode] = useState<'move' | 'draw' | 'connect'>('move');
  const [drag, setDrag] = useState<Point | null>(null);
  const [stroke, setStroke] = useState('');
  const [label, setLabel] = useState('');
  const gesture = useRef<{ start: Point; origin: Point; id: string; pointer: number } | null>(null);
  const nodes = graph
    ? space.pages.map((p, i) => {
        const angle = ((i - 1) * 2 * Math.PI) / Math.max(1, space.pages.length - 1) - 0.6;
        return {
          id: p.id,
          text: titleOf(p),
          ...(space.positions[p.id] ??
            (i === 0
              ? { x: 50, y: 50 }
              : { x: 50 + (small ? 30 : 35) * Math.cos(angle), y: 50 + 37 * Math.sin(angle) })),
        };
      })
    : space.stickies;
  const edges = graph
    ? space.pages.flatMap((p) => (p.parent ? [[p.parent, p.id] as const] : []))
    : space.lines;
  const current = selectedItem(nodes, selected);
  const links = nodes.filter((n) =>
    edges.some(([a, b]) => (a === current.id && b === n.id) || (b === current.id && a === n.id)),
  );
  function move(to: Point): void {
    const id = current.id;
    const position = (p: Point) => ({ x: p.x, y: p.y });
    const update = (p: Point) => (s: typeof space) =>
      graph
        ? { positions: { ...s.positions, [id]: position(p) } }
        : { stickies: s.stickies.map((n) => (n.id === id ? { ...n, ...position(p) } : n)) };
    act(`Moved “${current.text}”`, update(to), update(current));
  }
  function inside(p: Point): Point {
    return { x: clamp(p.x, (card * 50) / width + 1), y: clamp(p.y, 11) };
  }
  function choose(id: string): void {
    if (mode === 'connect' && current.id !== id) {
      if (links.some((n) => n.id === id)) {
        undo.notify('These notes are already connected.');
        return;
      }
      const line: [string, string] = [current.id, id];
      act(
        'Connected two notes',
        (s) => ({ lines: [...s.lines, line] }),
        (s) => ({ lines: s.lines.filter((l) => l !== line) }),
      );
      setMode('move');
    }
    setSelected(id);
  }
  function end(): void {
    gesture.current = null;
    setDrag(null);
    setStroke('');
  }
  const drawn = nodes.map((n) => (n.id === current.id && drag ? { ...n, ...drag } : n));
  return (
    <div className="space-y-3 p-3 sm:p-5">
      {!graph ? (
        <form
          className="flex flex-wrap gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            if (!label.trim()) return;
            const note = { id: newId(), text: label.trim(), x: 50, y: 48 };
            act(
              'Added a sticky note',
              (s) => ({ stickies: [...s.stickies, note] }),
              (s) => ({ stickies: s.stickies.filter((n) => n.id !== note.id) }),
            );
            setSelected(note.id);
            setLabel('');
            setMode('move');
          }}
        >
          <Input
            className="min-h-(--control-lg) min-w-28 flex-1"
            value={label}
            onChange={(e) => {
              setLabel(e.target.value);
            }}
            maxLength={50}
            placeholder="An idea…"
            aria-label="Sticky note"
          />
          <Button type="submit" variant="secondary" disabled={!label.trim()}>
            <Icon icon={Plus} size="sm" />
            Add note
          </Button>
          <Button
            variant="ghost"
            aria-pressed={mode === 'draw'}
            onClick={() => {
              setMode(mode === 'draw' ? 'move' : 'draw');
            }}
          >
            <Icon icon={Pencil} size="sm" />
            Draw
          </Button>
          <Button
            variant="ghost"
            aria-pressed={mode === 'connect'}
            onClick={() => {
              setMode(mode === 'connect' ? 'move' : 'connect');
            }}
          >
            <Icon icon={Link2} size="sm" />
            Connect
          </Button>
        </form>
      ) : null}
      <Text as="p" variant="bodySmall" tone="muted">
        {mode === 'draw'
          ? 'Draw on the board. Select Draw again to move notes.'
          : mode === 'connect'
            ? `Choose a second note to connect to “${current.text}”.`
            : graph
              ? 'Select a page to explore its links. Drag to rearrange.'
              : 'Drag a sticky note or select it and use the arrows.'}
      </Text>
      <svg
        aria-label={graph ? 'Page relationships' : 'Idea canvas'}
        role="group"
        viewBox={`0 0 ${String(width)} ${String(height)}`}
        preserveAspectRatio="none"
        className={cn(
          'w-full touch-none rounded-lg border border-divider bg-surface select-none',
          small ? 'h-105' : 'h-90',
          mode === 'draw' && 'cursor-crosshair',
        )}
        onPointerDown={(e) => {
          if (!e.isPrimary || e.button !== 0) return;
          const start = point(e);
          const id =
            e.target instanceof Element
              ? e.target.closest('[data-note]')?.getAttribute('data-note')
              : null;
          const node = nodes.find((n) => n.id === id);
          if (mode === 'draw') {
            setStroke(`M${String(start.x)} ${String(start.y)}`);
          } else if (node) {
            choose(node.id);
            if (mode === 'connect') return;
          } else return;
          gesture.current = {
            start,
            origin: node ?? start,
            id: node?.id ?? '',
            pointer: e.pointerId,
          };
          e.currentTarget.setPointerCapture(e.pointerId);
        }}
        onPointerMove={(e) => {
          const g = gesture.current;
          if (g?.pointer !== e.pointerId) return;
          const p = point(e);
          if (mode === 'draw') setStroke((prev) => prev + ` L${p.x.toFixed(2)} ${p.y.toFixed(2)}`);
          else
            setDrag(inside({ x: g.origin.x + p.x - g.start.x, y: g.origin.y + p.y - g.start.y }));
        }}
        onPointerUp={(e) => {
          if (gesture.current?.pointer !== e.pointerId) return;
          if (stroke.includes('L'))
            act(
              'Drew a line',
              (s) => ({ paths: [...s.paths, stroke] }),
              (s) => ({ paths: s.paths.slice(0, -1) }),
            );
          else if (drag) move(drag);
          end();
        }}
        onPointerCancel={end}
        onLostPointerCapture={end}
      >
        <defs>
          <pattern id="desk-grid" width="18" height="18" patternUnits="userSpaceOnUse">
            <circle cx="2" cy="2" r="1" className="fill-muted/30" />
          </pattern>
        </defs>
        <rect width="100%" height="100%" fill="url(#desk-grid)" />
        {edges.map(([a, b]) => {
          const from = drawn.find((n) => n.id === a),
            to = drawn.find((n) => n.id === b);
          return from && to ? (
            <line
              key={a + b}
              x1={String(from.x) + '%'}
              y1={String(from.y) + '%'}
              x2={String(to.x) + '%'}
              y2={String(to.y) + '%'}
              strokeWidth="2"
              className={
                a === current.id || b === current.id ? 'stroke-accent-text' : 'stroke-muted/50'
              }
            />
          ) : null;
        })}
        {graph ? null : (
          <g transform={`scale(${String(width / 100)} ${String(height / 100)})`}>
            {[...space.paths, stroke].map((path, i) =>
              path ? (
                <path
                  key={i}
                  d={path}
                  fill="none"
                  strokeWidth="3"
                  strokeLinecap="round"
                  vectorEffect="non-scaling-stroke"
                  className="stroke-accent-text"
                />
              ) : null,
            )}
          </g>
        )}
        {drawn.map((n) => (
          <foreignObject
            key={n.id}
            x={(n.x * width) / 100 - card / 2}
            y={(n.y * height) / 100 - 32}
            width={card}
            height={64}
          >
            <button
              type="button"
              className={cn(
                'flex size-full cursor-grab items-center justify-center gap-1 rounded-md border-2 border-divider bg-background px-1 text-sm font-semibold transition-colors hover:border-accent focus-visible:-outline-offset-4 active:cursor-grabbing',
                !graph && 'bg-accent/15',
                n.id === current.id && 'border-accent-text bg-background',
                mode === 'draw' && 'pointer-events-none',
              )}
              aria-pressed={n.id === current.id}
              data-note={n.id}
              onClick={(e) => {
                if (e.detail === 0) choose(n.id);
              }}
            >
              <Icon icon={GripVertical} size="sm" />
              <span className="line-clamp-2 wrap-anywhere">{n.text}</span>
            </button>
          </foreignObject>
        ))}
      </svg>
      <div className="flex flex-wrap items-center gap-1">
        <Select
          className="min-w-32 flex-1"
          aria-label={graph ? 'Select node' : 'Select sticky'}
          value={current.id}
          onChange={(e) => {
            choose(e.target.value);
          }}
        >
          {nodes.map((n) => (
            <option key={n.id} value={n.id}>
              {n.text}
            </option>
          ))}
        </Select>
        {(
          [
            ['left', -5, 0, ArrowLeft],
            ['right', 5, 0, ArrowRight],
            ['up', 0, -5, ArrowUp],
            ['down', 0, 5, ArrowDown],
          ] as const
        ).map(([name, x, y, icon]) => (
          <Button
            key={name}
            variant="subtle"
            title={'Move ' + name}
            aria-label={'Move ' + name}
            className="size-(--control-lg)"
            onClick={() => {
              move(inside({ x: current.x + x, y: current.y + y }));
            }}
          >
            <Icon icon={icon} />
          </Button>
        ))}
      </div>
      {graph ? (
        <div className="flex flex-wrap items-center gap-2">
          <Button
            variant="secondary"
            onClick={() => {
              open('Write', current.id);
            }}
          >
            Open page
          </Button>
          <Text as="span" variant="note" className="text-muted">
            Linked pages
          </Text>
          {links.map((n) => (
            <Button
              variant="ghost"
              key={n.id}
              onClick={() => {
                setSelected(n.id);
              }}
            >
              {n.text}
            </Button>
          ))}
        </div>
      ) : (
        <Input
          value={current.text}
          aria-label="Edit selected sticky"
          maxLength={50}
          onChange={(e) => {
            const text = e.target.value;
            change((s) => ({
              stickies: s.stickies.map((n) => (n.id === current.id ? { ...n, text } : n)),
            }));
          }}
        />
      )}
    </div>
  );
}
