import { Button, Icon, Select, Text, cn, focusRing, useUndo } from '@nix/ui';
import { ArrowRight, Download, FileInput, Globe } from 'lucide-react';
import { useRef, useState, type ReactNode } from 'react';
import { pageTree, selectedItem, titleOf, useWorkspace, jump, type Space } from './workspace';
import { Landscape } from './design';
import { Writing } from './writing';

export function ImportNote(): ReactNode {
  const { addPage, page } = useWorkspace();
  const input = useRef<HTMLInputElement>(null);
  const [error, setError] = useState('');
  const [reading, setReading] = useState(false);
  const [over, setOver] = useState(false);
  async function read(file: File): Promise<void> {
    setError('');
    if (!/\.(md|markdown)$/iu.test(file.name)) {
      setError('Choose a Markdown file ending in .md or .markdown.');
      return;
    }
    if (file.size > 128 * 1024) {
      setError('Try a Markdown file smaller than 128 KB.');
      return;
    }
    setReading(true);
    try {
      const body = await file.text();
      if (body.includes('\0')) {
        setError('This file contains binary data. Choose a text file.');
        return;
      }
      addPage(file.name.replace(/\.[^.]+$/u, ''), body);
      jump('workspace');
    } catch {
      setError('Couldn’t read that file. Choose it again or try another file.');
    } finally {
      setReading(false);
    }
  }
  return (
    <div
      className="space-y-2"
      onDragOver={(e) => {
        e.preventDefault();
        setOver(true);
      }}
      onDragLeave={() => {
        setOver(false);
      }}
      onDrop={(e) => {
        e.preventDefault();
        setOver(false);
        const file = e.dataTransfer.files[0];
        if (file && !reading) void read(file);
      }}
    >
      <input
        type="file"
        className="hidden"
        accept=".md,.markdown,text/markdown"
        aria-label="Markdown file"
        ref={input}
        onChange={(e) => {
          const file = e.target.files?.[0];
          e.target.value = '';
          if (file) void read(file);
        }}
      />
      <Button
        variant="secondary"
        className={cn('w-full border-dashed py-4', over && 'border-accent bg-accent/15')}
        disabled={reading}
        onClick={() => input.current?.click()}
      >
        <Icon icon={FileInput} />
        {reading ? 'Reading…' : 'Drop or choose Markdown'}
      </Button>
      <Text as="p" variant="bodySmall" tone="muted" className="wrap-anywhere">
        Adds a page under “{titleOf(page)}” in this tab. Up to 128 KB.
      </Text>
      {error ? (
        <Text as="p" variant="note" role="alert" className="text-danger">
          {error}
        </Text>
      ) : null}
    </div>
  );
}

export function LocalSite(): ReactNode {
  const { space, page, change } = useWorkspace();
  const [layout, setLayout] = useState<'Docs' | 'Blog'>('Docs');
  const [preview, setPreview] = useState(false);
  const pages = pageTree(space.pages);
  const choose = (id: string): void => {
    change(() => ({ active: id }));
  };
  return (
    <div className="min-w-0 overflow-hidden rounded-lg border border-divider bg-background shadow-sm">
      <div className="flex flex-wrap items-center gap-2 border-b border-divider bg-surface p-2 sm:px-4">
        <Text
          as="span"
          variant="note"
          className="mr-auto flex items-center gap-2 px-1 font-semibold text-muted"
        >
          <Icon icon={Globe} size="sm" />
          Local preview
        </Text>
        {(['Docs', 'Blog'] as const).map((v) => (
          <Button
            key={v}
            variant={v === layout ? 'secondary' : 'subtle'}
            aria-pressed={v === layout}
            onClick={() => {
              setLayout(v);
              setPreview(true);
            }}
          >
            {v}
          </Button>
        ))}
      </div>
      <Landscape cover={space.cover} />
      {preview ? (
        <div className="max-h-115 overflow-auto">
          <div
            className={cn(
              'flex flex-col gap-4 p-4 sm:p-6',
              layout === 'Docs' ? 'lg:flex-row' : 'text-center',
            )}
          >
            <nav
              aria-label="Preview pages"
              className={cn(
                'flex gap-2',
                layout === 'Docs'
                  ? 'flex-col lg:w-36 lg:shrink-0 lg:border-r lg:border-divider lg:pr-3'
                  : 'flex-wrap justify-center',
              )}
            >
              <strong className="p-1 text-accent-text wrap-anywhere">{space.name}</strong>
              {pages.map(({ page: p, depth }) => (
                <button
                  key={p.id}
                  type="button"
                  aria-current={p.id === page.id ? 'page' : undefined}
                  className={cn(
                    focusRing,
                    'min-h-(--control-lg) cursor-pointer rounded-md p-2 text-sm font-semibold wrap-anywhere transition hover:bg-surface active:bg-accent/15 aria-[current=page]:bg-accent/10',
                    layout === 'Docs' && 'text-left',
                    layout === 'Docs' && depth > 0 && 'pl-5',
                  )}
                  onClick={() => {
                    choose(p.id);
                  }}
                >
                  {titleOf(p)}
                </button>
              ))}
            </nav>
            <article className="min-w-0 flex-1 text-left">
              <Text
                as="h3"
                variant="h3"
                className={cn(
                  'mb-3 font-bold wrap-anywhere',
                  layout === 'Blog' && 'text-center font-serif text-2xl',
                )}
              >
                {titleOf(page)}
              </Text>
              <Writing key={page.id + page.body} source={page.body} />
              {page.parent === null ? (
                <>
                  <h4 className="mt-5 mb-2 font-bold">Tasks</h4>
                  {space.tasks.map((t) => (
                    <Text as="p" variant="note" className="py-1 wrap-anywhere" key={t.id}>
                      {t.title} · {t.stage} · {t.due}
                    </Text>
                  ))}
                </>
              ) : null}
            </article>
          </div>
        </div>
      ) : (
        <div className="space-y-3 p-6">
          <p className="font-bold wrap-anywhere">{space.name}</p>
          <Button
            onClick={() => {
              setPreview(true);
            }}
          >
            Preview my site
            <Icon icon={ArrowRight} size="sm" />
          </Button>
        </div>
      )}
    </div>
  );
}

export function markdownFor(space: Space): string {
  return [
    `# ${space.name}`,
    ...pageTree(space.pages).map(
      ({ page, depth }) => `${'#'.repeat(Math.min(6, depth + 2))} ${titleOf(page)}\n\n${page.body}`,
    ),
    '## Tasks',
    space.tasks
      .map(
        (t) =>
          `- [${t.stage === 'Done' ? 'x' : ' '}] ${t.title} · ${t.stage} · ${t.due}${t.owner ? ' · ' + t.owner : ''}${t.details ? '\n  ' + t.details : ''}`,
      )
      .join('\n'),
    '## Canvas',
    space.stickies.map((n) => '- ' + n.text).join('\n'),
    ...space.discussions.flatMap((d) => [
      '## Discussion on ' + titleOf(selectedItem(space.pages, d.pageId)),
      ...d.comments.map((c) => c.author + ' — ' + c.body),
    ]),
  ].join('\n\n');
}
export function TakeAway({ demo }: { demo: boolean }): ReactNode {
  const { space, friend, theme, continueDemo } = useWorkspace();
  const [format, setFormat] = useState('json');
  const undo = useUndo();
  function download(): void {
    const json = format === 'json';
    const body = json
      ? JSON.stringify(
          { workspace: space, companion: friend, theme: theme.ground, palette: theme.palette },
          null,
          2,
        )
      : markdownFor(space);
    const url = URL.createObjectURL(
      new Blob([body], { type: json ? 'application/json' : 'text/markdown;charset=utf-8' }),
    );
    const a = document.createElement('a');
    a.download = space.name.replace(/[^a-zA-Z0-9_-]+/gu, '-') + '.' + format;
    a.href = url;
    a.click();
    setTimeout(() => {
      URL.revokeObjectURL(url);
    }, 1000);
    undo.notify('Workspace download started');
  }
  return (
    <section
      aria-labelledby="portability-heading"
      id="portability"
      className="border-t border-divider bg-surface"
    >
      <div className="mx-auto grid w-full max-w-7xl gap-7 px-5 py-14 sm:px-10 md:grid-cols-2 lg:gap-16 lg:px-16 lg:py-20">
        <div className="space-y-4">
          <Text
            as="h2"
            variant="h1"
            id="portability-heading"
            className="font-bold text-balance max-lg:text-2xl"
          >
            Take your work with you.
          </Text>
          <Text as="p" variant="body" tone="muted" className="max-w-md">
            Keep this project as JSON, including your canvas and replies, or download the text as
            Markdown. Refreshing clears the workspace.
          </Text>
          <div className="flex flex-wrap items-center gap-2">
            <Select
              className="w-auto"
              aria-label="Download format"
              value={format}
              onChange={(e) => {
                setFormat(e.target.value);
              }}
            >
              <option value="json">JSON</option>
              <option value="md">Markdown</option>
            </Select>
            <Button onClick={download}>
              <Icon icon={Download} size="sm" />
              Download workspace
            </Button>
          </div>
          {demo ? (
            <>
              <Button variant="ghost" className="px-0" onClick={continueDemo}>
                Continue in demo
                <Icon icon={ArrowRight} size="sm" />
              </Button>
              <Text as="p" variant="bodySmall" tone="muted">
                Opens your pages, tasks, comments and companion in the full demo in this tab.
              </Text>
            </>
          ) : null}
        </div>
        <div className="space-y-4 self-center">
          <Text variant="h3" as="h3" className="font-bold">
            Bring a note of your own.
          </Text>
          <Text as="p" variant="body" tone="muted">
            Try editing it here, turn it into tasks or see how it would look on your site. Your file
            stays on this device.
          </Text>
          <ImportNote />
        </div>
      </div>
    </section>
  );
}
