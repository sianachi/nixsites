import {
  ChevronDown,
  Columns3,
  CornerDownLeft,
  Folder,
  List,
  ListChecks,
  SquarePen,
} from 'lucide-react';
import { Button, Dialog, Icon, Text, cn } from '@nix/ui';
import { useId, useRef, useState, type ReactNode } from 'react';
import { MobileDestinationPicker } from '@nix/web-collections/items/mobile-destination-picker';
import type { WorkspaceTree } from '@nix/web-collections/items/use-workspace-tree';
import { CaptureFormats, formatLabels, type CaptureFormat } from './capture-formats';

const formatIcons = { note: SquarePen, list: List, board: Columns3, 'habit-tracker': ListChecks };

/** Kept mounted by the workspace shell so closing the dialog retains an unfinished title. */
export function NoteCapture({
  open,
  tree,
  onClose,
  onCreated,
  onOpenStructured,
}: {
  readonly open: boolean;
  readonly tree: WorkspaceTree;
  readonly onClose: () => void;
  readonly onOpenStructured: (
    title: string,
    parentId: string | null,
    recipe?: Exclude<CaptureFormat, 'note'>,
  ) => void;
  readonly onCreated: (id: string, title: string, parentId: string | null) => void;
}): ReactNode {
  const [title, setTitle] = useState('');
  const [parentId, setParentId] = useState<string | null>(null);
  const [format, setFormat] = useState<CaptureFormat>('note');
  const [panel, setPanel] = useState<'formats' | 'destination' | null>(null);
  const [restored, setRestored] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const pending = useRef(false);
  const input = useRef<HTMLInputElement>(null);
  const formId = useId();
  const label = formatLabels[format];
  const noun = label.toLowerCase();
  const destination =
    parentId === null ? 'Workspace' : (tree.find(parentId)?.title ?? '') || 'Untitled';

  function dismiss(): void {
    if (pending.current) return;
    setRestored(title.trim() !== '');
    setPanel(null);
    setError(null);
    onClose();
  }

  function openStructured(recipe?: Exclude<CaptureFormat, 'note'>): void {
    onOpenStructured(title.trim(), parentId, recipe);
    setTitle('');
    setRestored(false);
    setFormat('note');
    setError(null);
    setPanel(null);
  }

  async function create(): Promise<void> {
    if (pending.current) return;
    if (format !== 'note') {
      openStructured(format);
      return;
    }
    pending.current = true;
    setSaving(true);
    setError(null);
    setPanel(null);
    try {
      const name = title.trim() || 'Untitled note';
      const outcome = await tree.create(parentId, name);
      if (outcome.id === null) {
        setError(outcome.refusal ?? 'The note could not be created.');
        return;
      }
      setTitle('');
      setRestored(false);
      onClose();
      onCreated(outcome.id, name, parentId);
    } catch {
      setError('The note could not be created. Check the workspace before retrying.');
    } finally {
      pending.current = false;
      setSaving(false);
    }
  }

  return (
    <Dialog
      open={open}
      title={`New ${noun}`}
      titleHidden
      className="group/capture"
      initialFocus={input}
      swipeToClose={!saving}
      onClose={dismiss}
      actions={
        <div className="flex min-w-0 w-full items-center justify-between gap-2 border-t-2 border-divider/60 pt-3 group-has-[input:focus-visible]/capture:border-accent">
          <Button
            variant="subtle"
            className="min-w-0"
            aria-label={`Create in: ${destination}`}
            title={`Create in: ${destination}`}
            disabled={saving}
            aria-expanded={panel === 'destination'}
            onClick={() => {
              setPanel(panel === 'destination' ? null : 'destination');
            }}
          >
            <Icon icon={Folder} size="sm" className="shrink-0" />
            <span className="min-w-0 truncate">{destination}</span>
            <Icon icon={ChevronDown} size="sm" className="shrink-0" />
          </Button>
          <Button type="submit" form={formId} disabled={saving} className="shrink-0">
            {saving ? 'Creating…' : format === 'note' ? 'Create note' : `Set up ${noun}`}
            <Icon icon={CornerDownLeft} size="sm" className="hidden sm:block" />
          </Button>
        </div>
      }
    >
      <div
        aria-hidden="true"
        className="pointer-events-none absolute inset-0 -z-10 rounded-[inherit] bg-linear-to-br from-accent/12 via-transparent to-accent/5"
      />
      <form
        id={formId}
        onSubmit={(event) => {
          event.preventDefault();
          void create();
        }}
        className="flex min-w-0 flex-col gap-3 sm:pt-(--control-md) sm:any-pointer-coarse:pt-(--control-lg)"
      >
        <Button
          variant="subtle"
          className="self-start sm:absolute sm:top-3 sm:left-5"
          aria-label={`New ${noun}, choose format`}
          aria-expanded={panel === 'formats'}
          disabled={saving}
          onClick={() => {
            setPanel(panel === 'formats' ? null : 'formats');
          }}
        >
          <span className="grid size-7 place-items-center rounded-md bg-accent/15 text-accent-text">
            <Icon icon={formatIcons[format]} size="sm" />
          </span>
          <span className="text-foreground">New {noun}</span>
          <Icon
            icon={ChevronDown}
            size="sm"
            className={cn('motion-safe:transition-transform', panel === 'formats' && 'rotate-180')}
          />
        </Button>
        {panel === 'formats' ? (
          <CaptureFormats
            selected={format}
            onChoose={(next) => {
              setFormat(next);
              setPanel(null);
              setError(null);
              input.current?.focus();
            }}
            onMore={() => {
              openStructured();
            }}
          />
        ) : null}
        <input
          ref={input}
          aria-label={`${label} title`}
          value={title}
          disabled={saving}
          maxLength={240}
          placeholder={`Untitled ${noun}`}
          enterKeyHint="done"
          onChange={(event) => {
            setTitle(event.target.value);
            setRestored(false);
          }}
          className="min-h-(--control-lg) w-full min-w-0 bg-transparent px-1 py-2 font-heading text-xl font-semibold tracking-tight text-foreground caret-accent-text outline-hidden placeholder:text-muted sm:text-2xl"
        />
        {restored && !error ? (
          <Text variant="caption" tone="muted" role="status">
            Draft restored
          </Text>
        ) : null}
        {error ? (
          <Text variant="note" role="alert">
            {error}
          </Text>
        ) : null}
        {panel === 'destination' ? (
          <MobileDestinationPicker
            tree={tree}
            parentId={parentId}
            onChange={setParentId}
            disabled={saving}
          />
        ) : null}
      </form>
    </Dialog>
  );
}
