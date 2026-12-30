import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';

import { buildCatalog, renderCatalog } from '@nix/structure-spec';

export * from '@nix/companion/tool-catalog';
let cached: string | undefined;
export function chatCatalog(): string {
  if (cached !== undefined) return cached;
  const require = createRequire(import.meta.url);
  const root = dirname(require.resolve('@nix/structure-spec/package.json'));
  const patterns = readFileSync(join(root, 'catalog', 'patterns.txt'), 'utf8');
  cached = `${renderCatalog(buildCatalog(), patterns).trimEnd()}\n`;
  return cached;
}

/** Cached at the same path the web's prompt snapshot test writes; see openui.txt's header note. */
let openUi: string | undefined;
export function openUiCatalog(): string {
  openUi ??= readFileSync(new URL('./openui.txt', import.meta.url), 'utf8');
  return openUi;
}

export { operationFromToolName } from '@nix/companion/tool-wire';

/** The "Section: Structure operations" line of the catalog, so the capability sentence cannot drift. */
export function structureOperations(): string[] {
  const marker = 'Section: Structure operations\n';
  const text = chatCatalog();
  const start = text.indexOf(marker);
  if (start === -1) return [];
  const rest = text.slice(start + marker.length);
  const end = rest.indexOf('\n');
  const line = (end === -1 ? rest : rest.slice(0, end)).trim();
  if (line === '') return [];
  return line
    .split(', ')
    .map((part) => part.trim())
    .filter((part) => part !== '');
}
