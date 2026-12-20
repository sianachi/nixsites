import { Button, Icon, Input, Text } from '@nix/ui';
import { ChevronDown, ChevronUp, X } from 'lucide-react';
import { useEffect, useRef, useState, type ReactNode, type RefObject } from 'react';

// Drawn by the browser's highlight registry, so the messages' own markup is never touched.
const highlightStyle = `::highlight(chat-find){background:Mark;color:MarkText}
::highlight(chat-find-current){background:Highlight;color:HighlightText}`;

/** Find over the messages that are loaded: highlights every match, steps through them. `version`
 * changes whenever the messages do, so the matches follow new replies. */
export function ChatFind({
  root,
  version,
  onClose,
}: {
  readonly root: RefObject<HTMLElement | null>;
  readonly version: string;
  readonly onClose: () => void;
}): ReactNode {
  const [query, setQuery] = useState('');
  const [ranges, setRanges] = useState<readonly Range[]>([]);
  const [current, setCurrent] = useState(0);
  const input = useRef<HTMLInputElement | null>(null);
  const index = Math.min(current, Math.max(ranges.length - 1, 0));
  useEffect(() => {
    input.current?.focus();
  }, []);
  useEffect(() => {
    const needle = query.trim().toLowerCase();
    const log = root.current?.querySelector('[role="log"]');
    const found: Range[] = [];
    if (needle && log) {
      const walker = document.createTreeWalker(log, NodeFilter.SHOW_TEXT);
      for (let node = walker.nextNode(); node; node = walker.nextNode()) {
        if (node.parentElement?.closest('textarea,button,script,style')) continue;
        const text = (node.nodeValue ?? '').toLowerCase();
        for (
          let at = text.indexOf(needle);
          at !== -1;
          at = text.indexOf(needle, at + needle.length)
        ) {
          const range = document.createRange();
          range.setStart(node, at);
          range.setEnd(node, at + needle.length);
          found.push(range);
        }
      }
    }
    // The ranges are read from the drawn messages, so they are set once this pass has painted.
    const frame = requestAnimationFrame(() => {
      setRanges(found);
    });
    return () => {
      cancelAnimationFrame(frame);
    };
  }, [query, version, root]);
  useEffect(() => {
    // Browsers without the highlight registry still get the count and the scroll.
    if (typeof CSS === 'undefined' || !('highlights' in CSS)) return;
    const mark = ranges.filter((_, at) => at !== index);
    CSS.highlights.set('chat-find', new Highlight(...mark));
    const now = ranges[index];
    if (now) CSS.highlights.set('chat-find-current', new Highlight(now));
    else CSS.highlights.delete('chat-find-current');
    return () => {
      CSS.highlights.delete('chat-find');
      CSS.highlights.delete('chat-find-current');
    };
  }, [ranges, index]);
  useEffect(() => {
    // Only a new search or a step scrolls: a reply arriving must not pull the view away.
    const target = ranges[index]?.startContainer.parentElement;
    if (target && typeof target.scrollIntoView === 'function')
      target.scrollIntoView({ block: 'center' });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [index, query, ranges.length > 0]);
  function step(by: number) {
    if (ranges.length) setCurrent((index + by + ranges.length) % ranges.length);
  }
  const status = ranges.length
    ? `${String(index + 1)} of ${String(ranges.length)}`
    : query.trim()
      ? 'No matches'
      : '';
  return (
    <div role="search" className="flex min-w-0 items-center gap-1 px-3 @sm:px-4">
      <style>{highlightStyle}</style>
      <Input
        ref={input}
        type="search"
        aria-label="Find in conversation"
        placeholder="Find in conversation"
        value={query}
        className="min-w-0 flex-1"
        onChange={(event) => {
          setQuery(event.currentTarget.value);
          setCurrent(0);
        }}
        onKeyDown={(event) => {
          if (event.key === 'Escape') {
            event.preventDefault();
            onClose();
          } else if (event.key === 'Enter') {
            event.preventDefault();
            step(event.shiftKey ? -1 : 1);
          }
        }}
      />
      <Text role="status" variant="caption" tone="muted" className="shrink-0">
        {status}
      </Text>
      <Button
        variant="ghost"
        aria-label="Previous match"
        disabled={!ranges.length}
        onClick={() => {
          step(-1);
        }}
      >
        <Icon icon={ChevronUp} size="sm" />
      </Button>
      <Button
        variant="ghost"
        aria-label="Next match"
        disabled={!ranges.length}
        onClick={() => {
          step(1);
        }}
      >
        <Icon icon={ChevronDown} size="sm" />
      </Button>
      <Button variant="ghost" aria-label="Close find" onClick={onClose}>
        <Icon icon={X} size="sm" />
      </Button>
    </div>
  );
}
