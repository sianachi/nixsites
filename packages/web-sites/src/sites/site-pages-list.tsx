import type { SitePage } from '@nix/api-client';
import { Button, Input, Text } from '@nix/ui';
import { useEffect, useState, type ReactNode } from 'react';

// Module-level so its identity is stable and React calls it only when the input mounts.
function focusOnMount(node: HTMLInputElement | null): void {
  node?.focus();
}

/** Entries without a page of their own, in the order they are shown after the pages. */
const OTHERS = [
  {
    kind: 'file',
    title: 'Files',
    detail: 'Readers open these from the pages that use them. They have no page of their own.',
  },
  {
    kind: 'theme',
    title: 'Theme files',
    detail: 'These shape the site and are never published as pages.',
  },
  {
    kind: 'reserved',
    title: 'Not in the live site',
    detail:
      'Nothing is served at these paths now. Each is kept for its item, should it be published.',
  },
] as const;

/**
 * The site's page paths, apart from the files and kept paths a reader cannot open. Setting a path pins it, so a later publish never re-derives it, and the
 * old path keeps working as a permanent redirect.
 */
export function SitePagesList({
  listPages,
  setPath,
  canManage,
  liveBuildId,
}: {
  readonly listPages: () => Promise<readonly SitePage[]>;
  readonly setPath: (itemId: string, path: string) => Promise<string | null>;
  readonly canManage: boolean;
  /** The list is read again when another build goes live. */
  readonly liveBuildId: string | null;
}): ReactNode {
  const [pages, setPages] = useState<readonly SitePage[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [editing, setEditing] = useState<{ itemId: string; path: string } | null>(null);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  // The page whose Change button takes focus back after its edit closes.
  const [returnFocusTo, setReturnFocusTo] = useState<string | null>(null);

  useEffect(() => {
    let live = true;
    listPages()
      .then((loaded) => {
        if (!live) return;
        setError(null);
        setPages(loaded);
      })
      .catch(() => {
        if (live) setError('The page paths could not be loaded.');
      });
    return () => {
      live = false;
    };
  }, [attempt, listPages, liveBuildId]);

  async function save(itemId: string, path: string): Promise<void> {
    setSaving(true);
    setSaveError(null);
    const refusal = await setPath(itemId, path);
    setSaving(false);
    if (refusal !== null) {
      setSaveError(refusal);
      return;
    }
    setReturnFocusTo(itemId);
    setEditing(null);
    setAttempt((value) => value + 1);
  }

  if (error !== null)
    return (
      <div role="alert" className="flex flex-col items-start gap-2">
        <Text variant="note">{error}</Text>
        <Button
          variant="secondary"
          onClick={() => {
            setAttempt((value) => value + 1);
          }}
        >
          Retry
        </Button>
      </div>
    );
  if (pages === null)
    return (
      <Text variant="note" tone="muted" role="status">
        Loading page paths…
      </Text>
    );
  if (pages.length === 0)
    return (
      <Text variant="note" tone="muted" role="status">
        No pages yet. Paths are chosen the first time the site is published.
      </Text>
    );

  const live = pages.filter((page) => page.kind === 'page');

  function list(shown: readonly SitePage[], label: string, hasPath: boolean): ReactNode {
    return (
      <ul className="flex flex-col gap-2" aria-label={label}>
        {shown.map((page) => {
          const title = page.title ?? 'Untitled';
          const isEditing = editing?.itemId === page.itemId;
          return (
            <li key={page.itemId} className="flex flex-col gap-1">
              <Text variant="note" as="span">
                {title}
              </Text>
              {!hasPath ? null : isEditing ? (
                <form
                  className="flex flex-col gap-2"
                  onSubmit={(event) => {
                    event.preventDefault();
                    void save(page.itemId, editing.path);
                  }}
                >
                  <Input
                    ref={focusOnMount}
                    aria-label={`Path for ${title}`}
                    aria-describedby={`${page.itemId}-path-hint`}
                    value={editing.path}
                    onChange={(event) => {
                      setEditing({ itemId: page.itemId, path: event.currentTarget.value });
                    }}
                  />
                  <Text id={`${page.itemId}-path-hint`} variant="note" tone="muted">
                    {`The old path, ${page.path}, keeps redirecting to the new one.`}
                  </Text>
                  <div className="flex gap-2">
                    <Button
                      variant="secondary"
                      onClick={() => {
                        setReturnFocusTo(page.itemId);
                        setEditing(null);
                        setSaveError(null);
                      }}
                    >
                      Cancel
                    </Button>
                    <Button type="submit" disabled={saving}>
                      Save path
                    </Button>
                  </div>
                  {saveError === null ? null : (
                    <Text role="alert" variant="note">
                      {saveError}
                    </Text>
                  )}
                </form>
              ) : (
                <div className="flex items-center justify-between gap-2">
                  <Text variant="note" as="span" tone="muted">
                    {page.pinned ? `${page.path} (pinned)` : page.path}
                    {page.livePath === null || page.livePath === page.path
                      ? null
                      : `. Served at ${page.livePath} until you publish again.`}
                  </Text>
                  {canManage && page.path !== '/' ? (
                    <Button
                      ref={(node: HTMLButtonElement | null) => {
                        if (node === null || returnFocusTo !== page.itemId) return;
                        setReturnFocusTo(null);
                        node.focus();
                      }}
                      variant="subtle"
                      aria-label={`Change the path of ${title}`}
                      onClick={() => {
                        setSaveError(null);
                        setEditing({ itemId: page.itemId, path: page.path });
                      }}
                    >
                      Change
                    </Button>
                  ) : null}
                </div>
              )}
            </li>
          );
        })}
      </ul>
    );
  }

  return (
    <div className="flex flex-col gap-4">
      {live.length === 0 ? null : list(live, 'Page paths', true)}
      {OTHERS.map(({ kind, title, detail }) => {
        const shown = pages.filter((page) => page.kind === kind);
        return shown.length === 0 ? null : (
          <div key={kind} className="flex flex-col gap-2">
            <div>
              <Text variant="note" as="h4">
                {`${title} (${String(shown.length)})`}
              </Text>
              <Text variant="note" tone="muted">
                {detail}
              </Text>
            </div>
            {list(shown, title, kind === 'reserved')}
          </div>
        );
      })}
    </div>
  );
}
