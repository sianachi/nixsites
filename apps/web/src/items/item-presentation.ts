import { FileText, type LucideIcon } from 'lucide-react';

import type { TreeItem } from '@nix/web-collections/items/use-workspace-tree';
import { findViewKind } from '@nix/web-views/core/view-kinds';
import { bodyKindIcon } from '@nix/web-views/drive/drive-icons';

const bodyLabels: Readonly<Record<string, string>> = {
  note: 'Note',
  canvas: 'Canvas',
  spreadsheet: 'Spreadsheet',
  chat: 'Chat',
  message: 'Message',
  file: 'File',
  link: 'Link',
  artifact: 'Artifact',
};

/** Use the registered view vocabulary, falling back to the item's body. */
export function itemPresentation(
  item: Pick<TreeItem, 'type' | 'title' | 'defaultViewKind'> | null | undefined,
  viewKind?: string,
): { readonly label: string; readonly icon: LucideIcon } {
  const view = findViewKind(viewKind ?? item?.defaultViewKind ?? '');
  if (view) return view;
  return item
    ? { label: bodyLabels[item.type] ?? 'Last opened', icon: bodyKindIcon(item) }
    : { label: 'Last opened', icon: FileText };
}
