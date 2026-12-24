import { Button, Text } from '@nix/ui';
import { useState, type ReactNode } from 'react';

import type { PropertyDefinition, ViewFilterRule } from '@nix/web-collections/core/container-model';
import { FilterRulesEditor } from '../core/filter-rules-editor';
import { ruleWords } from './rule-words';

/**
 * What the smart list asks, as chips with a live count, and an Edit rules panel in place.
 * The panel edits a draft; nothing is stored until Save rules, and `previewCount` says what the
 * draft would match before that.
 */
export function RulesBar(props: {
  readonly rules: readonly ViewFilterRule[];
  readonly schema: readonly PropertyDefinition[];
  readonly count: string;
  readonly previewCount: (draft: readonly ViewFilterRule[]) => string;
  readonly onSave: (draft: readonly ViewFilterRule[]) => Promise<string | null>;
}): ReactNode {
  const { rules, schema, count, previewCount, onSave } = props;
  const [draft, setDraft] = useState<readonly ViewFilterRule[] | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function save(next: readonly ViewFilterRule[]): Promise<void> {
    if (saving) return;
    setSaving(true);
    setError(null);
    const refusal = await onSave(next);
    setSaving(false);
    if (refusal === null) setDraft(null);
    else setError(refusal);
  }

  return (
    <div className="flex min-w-0 flex-col gap-2">
      <div className="flex flex-wrap items-center gap-2 rounded-md bg-view-header px-3 py-2">
        <Text variant="note" as="span" role="status" className="font-semibold">
          {count}
        </Text>
        {rules.map((rule, index) => (
          <Text
            // Rules have no id; position is their identity in a stored list.
            key={index}
            variant="caption"
            tone="muted"
            as="span"
            className="rounded-full border border-divider px-2 py-0.5 wrap-anywhere"
          >
            {ruleWords(rule, schema)}
          </Text>
        ))}
        <Button
          variant="secondary"
          aria-expanded={draft !== null}
          onClick={() => {
            setError(null);
            setDraft(draft === null ? rules : null);
          }}
        >
          {draft === null ? 'Edit rules' : 'Close'}
        </Button>
      </div>
      {draft === null ? null : (
        <section
          aria-label="Edit the rules of this list"
          className="flex min-w-0 flex-col gap-3 bg-surface p-3"
        >
          <FilterRulesEditor rules={draft} schema={schema} onChange={setDraft} />
          <Text variant="note" tone="muted" role="status">
            {previewCount(draft)}
          </Text>
          {error === null ? null : (
            <Text variant="note" as="p" role="alert">
              {error}
            </Text>
          )}
          <div className="flex flex-wrap gap-2">
            <Button
              aria-disabled={saving}
              onClick={() => {
                void save(draft);
              }}
            >
              {saving ? 'Saving rules' : 'Save rules'}
            </Button>
            <Button
              variant="secondary"
              onClick={() => {
                setDraft(null);
              }}
            >
              Cancel
            </Button>
          </div>
        </section>
      )}
    </div>
  );
}

/** "N hidden" opening the rows the person hid, each with Show again. */
export function HiddenTray(props: {
  readonly rows: readonly { readonly id: string; readonly title: string | null }[];
  readonly onShow: (id: string, title: string | null) => void;
}): ReactNode {
  const { rows, onShow } = props;
  const [open, setOpen] = useState(false);
  return (
    <div className="flex min-w-0 flex-col gap-1">
      <Text variant="caption" tone="muted" role="status">
        {String(rows.length)} hidden{' · '}
        <button
          type="button"
          aria-expanded={open}
          className="underline any-pointer-coarse:min-h-(--control-lg)"
          onClick={() => {
            setOpen(!open);
          }}
        >
          {open ? 'Close hidden list' : 'Show hidden items'}
        </button>
      </Text>
      {open ? (
        <ul aria-label="Hidden items" className="flex flex-col gap-1">
          {rows.map((row) => (
            <li key={row.id} className="flex items-center gap-2">
              <Text variant="note" as="span" className="min-w-0 flex-1 wrap-anywhere">
                {row.title ?? 'Untitled'}
              </Text>
              <Button
                variant="secondary"
                onClick={() => {
                  onShow(row.id, row.title);
                }}
              >
                Show again
                <span className="sr-only"> {row.title ?? 'Untitled'}</span>
              </Button>
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}
