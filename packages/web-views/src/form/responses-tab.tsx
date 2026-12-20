import { Button, Text } from '@nix/ui';
import { Trash2 } from 'lucide-react';
import { Icon } from '@nix/ui';
import type { ReactNode } from 'react';

import type { FormBlock, PropertyValue } from '@nix/web-collections/core/container-model';
import { useOptionalItemCommands } from '@nix/web-collections/items/item-commands-context';
import { publishNotice } from '@nix/web-foundation/lib/notices';
import { isEmpty } from './form-flow';
import { showAnswer } from './form-review';
import { FORM_SOURCE } from './submission-fields';
import type { ViewRendererProps } from '../core/view-kinds';

function csvCell(text: string): string {
  return /[",\n\r]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
}

/** The form's responses: the container's child entries, one row each, with their answers. */
export function ResponsesTab({ container, view }: ViewRendererProps): ReactNode {
  const commands = useOptionalItemCommands();
  const fields: FormBlock[] = (view.interactiveForm?.pages ?? [])
    .flatMap((page) => page.blocks)
    .filter((block) => block.kind === 'field' && block.propertyKey !== null);
  const responses = container.children.filter(
    (item) => item.properties[FORM_SOURCE.key] === view.id,
  );
  const cell = (value: PropertyValue | undefined): string =>
    value === undefined || isEmpty(value) ? '' : showAnswer(value);

  function copyCsv(): void {
    const rows = [
      ['Response', ...fields.map((field) => field.text)],
      ...responses.map((item) => [
        item.title,
        ...fields.map((field) => cell(item.properties[field.propertyKey ?? ''] as PropertyValue)),
      ]),
    ];
    const text = rows.map((row) => row.map(csvCell).join(',')).join('\n');
    const failed = (): void => {
      publishNotice({ key: 'form-responses', message: 'Could not copy the responses.' });
    };
    if (!('clipboard' in navigator)) {
      failed();
      return;
    }
    navigator.clipboard.writeText(text).then(() => {
      publishNotice({
        key: 'form-responses',
        message: `Copied ${String(responses.length)} ${responses.length === 1 ? 'response' : 'responses'} as CSV.`,
      });
    }, failed);
  }

  return (
    <section aria-label="Responses" className="flex min-w-0 flex-col gap-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <Text as="h2" variant="h5">
            Responses
          </Text>
          <Text variant="note" tone="muted">
            {String(responses.length)} {responses.length === 1 ? 'response' : 'responses'}. Each is
            an entry inside this note.
          </Text>
        </div>
        <Button variant="secondary" disabled={responses.length === 0} onClick={copyCsv}>
          Copy as CSV
        </Button>
      </div>
      {responses.length === 0 ? (
        <Text variant="note" tone="muted">
          No responses yet. Fill the form or share its public link.
        </Text>
      ) : (
        <div className="min-w-0 overflow-x-auto">
          <table className="w-full border-collapse text-left">
            <thead>
              <tr>
                <th className="p-2">Response</th>
                {fields.map((field) => (
                  <th key={field.id} className="p-2">
                    {field.text}
                  </th>
                ))}
                <th className="p-2">
                  <span className="sr-only">Actions</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {responses.map((item) => (
                <tr key={item.id} className="border-t border-divider">
                  <td className="p-2 wrap-anywhere">{item.title || 'Untitled'}</td>
                  {fields.map((field) => (
                    <td key={field.id} className="p-2 wrap-anywhere">
                      {cell(item.properties[field.propertyKey ?? ''] as PropertyValue)}
                    </td>
                  ))}
                  <td className="p-2">
                    {commands === null ? null : (
                      <Button
                        variant="icon"
                        aria-label={`Delete ${item.title || 'Untitled'}`}
                        onClick={() => {
                          commands.deleteItem({
                            id: item.id,
                            title: item.title,
                            hasChildren: false,
                          });
                        }}
                      >
                        <Icon icon={Trash2} size="sm" />
                      </Button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}
