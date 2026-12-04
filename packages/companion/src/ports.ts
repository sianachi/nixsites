import type { NixClient } from '@nix/api-client';
import type { MarkdownImportScan, MarkdownLoss } from '@nix/markdown';
import type { PreviewBodyEditScope, PreviewTextRange } from '@nix/structure-spec';

/** `runWorkspaceTool` never reads the wall clock directly, so a fixed fake can
 * stand in for it in tests. (`CompanionBodies.append` still calls
 * `crypto.randomUUID()` for its own idempotency key; that is unrelated to the
 * executor's id port and is not yet routed through `CompanionIds`.) */
export interface CompanionClock {
  today(): string;
  timeZone(): string;
  now(): Date;
}

export interface CompanionIds {
  uuid(): string;
}

/** One edit inside a note body. A section is the blocks from a top-level heading up to the next
 * heading of the same or higher level; a passage is text inside a single paragraph, heading or
 * code block, wherever it sits (a list item, a table cell, a callout). */
export type BodyEdit =
  | { kind: 'section'; heading: string; markdown: string }
  | { kind: 'passage'; find: string; replace: string };

/** What an edit would do, computed from the note as it is now and without writing anything. */
export interface BodyEditPlan {
  /** A section, or the kind of block a passage sits in. */
  scope: PreviewBodyEditScope;
  /** For a passage: what changes in `before` and what replaces it in `after`. */
  beforeRange?: PreviewTextRange;
  afterRange?: PreviewTextRange;
  /** The edited blocks as Markdown now. For a section whose heading is kept, includes it. */
  before: string;
  /** The same blocks as Markdown after the edit. */
  after: string;
  blocksRemoved: number;
  blocksAdded: number;
  /** What the replaced blocks carry that Markdown cannot (a comment, a colour, alignment): the
   * edit drops it. */
  losses: readonly MarkdownLoss[];
  markdownChanges: MarkdownImportScan;
  /** Where the edit lands and what it replaces. Apply refuses when this no longer matches. */
  fingerprint: string;
}

export interface BodyEditResult {
  id: string;
  replaced: true;
  blocksRemoved: number;
  blocksAdded: number;
  markdownChanges: MarkdownImportScan;
}

export interface CompanionBodies {
  read(itemId: string, signal: AbortSignal): Promise<unknown>;
  append(itemId: string, markdown: string, signal: AbortSignal): Promise<unknown>;
  /** Plans an edit without writing. Throws `WorkspaceToolRefusal` when it cannot be placed. */
  planEdit(itemId: string, edit: BodyEdit, signal: AbortSignal): Promise<BodyEditPlan>;
  /** Plans the edit again against the latest note and writes it only when the plan's fingerprint
   * still equals `approved`, the fingerprint the owner's preview showed. */
  applyEdit(
    itemId: string,
    edit: BodyEdit,
    approved: string,
    signal: AbortSignal,
  ): Promise<BodyEditResult>;
}

/** What reading one file item gave: its text, or for an image a `data:image/...;base64` URL the
 * model sees as a picture. `truncated` says the text stopped short of the whole file. */
export interface FileRead {
  fileName: string;
  mediaType: string;
  text?: string;
  image?: string;
  truncated: boolean;
}

export interface CompanionFiles {
  /** Throws `WorkspaceToolRefusal` for a file it cannot turn into text or a picture. */
  read(itemId: string, signal: AbortSignal): Promise<FileRead>;
}

/**
 * Reading and drawing on a canvas, which needs the collaboration service with the acting token: only the
 * companion's server-side tools have it. Left out in the web app, where `read_canvas` and `edit_canvas` answer
 * with a plain note instead of failing the turn.
 */
export interface CompanionCanvas {
  /** One page of elements, as the pet's canvas read returns it. `query` is `{after?, limit?}` unchecked. */
  read(itemId: string, query: unknown, signal: AbortSignal): Promise<unknown>;
  /** Compiles the plan against the canvas as it is now and applies it; throws when the plan is refused. */
  edit(
    itemId: string,
    plan: unknown,
    signal: AbortSignal,
  ): Promise<{ added: number; changed: number; removed: number; docId: string; seq: string }>;
}

/** Everything the executor touches outside its own pure logic, gathered so a
 * caller supplies exactly one object and a test supplies exactly one fake. */
export interface CompanionPorts {
  core: NixClient;
  collab: NixClient;
  bodies: CompanionBodies;
  clock: CompanionClock;
  ids: CompanionIds;
  /** Left out where nothing can decode files (the CLI); reading a file then refuses. */
  files?: CompanionFiles;
  /** Left out where no collaboration token is at hand (the web app, the CLI). */
  canvas?: CompanionCanvas;
}

export function defaultClock(): CompanionClock {
  const timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  return {
    today() {
      const now = new Date();
      const year = String(now.getFullYear());
      const month = String(now.getMonth() + 1).padStart(2, '0');
      const day = String(now.getDate()).padStart(2, '0');
      return `${year}-${month}-${day}`;
    },
    timeZone() {
      return timeZone;
    },
    now() {
      return new Date();
    },
  };
}

export function defaultIds(): CompanionIds {
  return {
    uuid() {
      return crypto.randomUUID();
    },
  };
}
