/** One item as a computed read sees it: Core's item snapshot. */
export interface MirrorItem {
  readonly id: string;
  readonly workspaceId: string;
  readonly parentId: string | null;
  readonly type: string;
  readonly title: string;
  readonly seq: number | string;
  readonly revision: string;
  readonly lifecycleState: string;
  readonly properties: Record<string, unknown>;
  readonly computedProperties: Record<string, unknown> | null;
  readonly schema: Record<string, unknown> | null;
  readonly views: Record<string, unknown> | null;
  readonly recurrence: Record<string, unknown> | null;
  readonly noDelete: boolean;
  readonly noChildren: boolean;
  readonly settings?: {
    readonly comments: boolean;
    readonly suggesting: boolean;
    readonly reviewStates: boolean;
    readonly fullWidth: boolean;
    readonly hideChildren?: boolean | null;
  } | null;
  readonly viewsVersion?: string | null;
  readonly managedBy: string | null;
  readonly createdAt: string;
  readonly updatedAt: string | null;
  readonly canWrite: boolean;
  readonly locked: boolean;
  readonly canPersistBody: boolean;
  readonly metadataExpiresAt: string | null;
  readonly bodyDocId: string | null;
  readonly bodyHeadSeq: string | null;
  readonly file: {
    readonly versionId: string;
    readonly fileName: string;
    readonly mediaType: string;
    readonly byteLength: number;
    readonly sha256: string;
  } | null;
}

/** What a computed read may see: the items, read-only, and the clock. */
export interface ViewSource {
  /** One item by id, or undefined when it is not there. */
  readonly item: (id: string) => Promise<MirrorItem | undefined>;
  /** Every active item of one workspace, siblings in Core's order. */
  readonly workspaceItems: (workspaceId: string) => Promise<readonly MirrorItem[]>;
  /** Distinguishes an empty workspace from one whose items are still loading. */
  readonly workspaceComplete?: (workspaceId: string) => Promise<boolean>;
  /** The workspace's daily-note feature and calendar setting together; unknown until loaded. */
  readonly dailyNotesOnCalendar?: (workspaceId: string) => Promise<boolean | undefined>;
  /**
   * One parent's active children, in the same order. Optional: a source that already keeps a
   * lookup by parent answers without the caller scanning the whole workspace.
   */
  readonly children?: (workspaceId: string, parentId: string) => Promise<readonly MirrorItem[]>;
  /** Now, as Core's clock would read it; fixtures pin it. */
  readonly now: () => Date;
  /** The acting principal's id; undefined when unknown (reads that need it return null). */
  readonly principalId?: string;
  /** The caller's preferred IANA zone; null when they set none (UTC); undefined when unknown. */
  readonly timeZone?: string | null;
  /** Every workspace the caller may read. */
  readonly workspaceIds?: () => Promise<readonly string[]>;
}

export interface ViewRequest {
  readonly method: 'GET' | 'POST';
  readonly url: URL;
  /** The parsed JSON body of a POST read, else null. */
  readonly body: unknown;
}

/** Core's answer: a 200 body in Core's JSON shape, or a problem with Core's code. */
export type ViewAnswer =
  | { readonly status: 200; readonly body: unknown }
  | { readonly status: number; readonly code: string; readonly detail: string };

/** One slice's computation. Returns null when it cannot answer this request, never a guess. */
export type ViewCompute = (
  source: ViewSource,
  request: ViewRequest,
  match: RegExpExecArray,
) => Promise<ViewAnswer | null>;

export interface ViewRoute {
  readonly method: ViewRequest['method'];
  readonly pattern: RegExp;
  readonly compute: ViewCompute;
}

/** Only treat an empty list as authoritative once the source says the workspace is complete. */
export async function syncedWorkspaceItems(
  source: ViewSource,
  workspaceId: string,
): Promise<readonly MirrorItem[] | null> {
  const items = await source.workspaceItems(workspaceId);
  return items.length > 0 || (await source.workspaceComplete?.(workspaceId)) ? items : null;
}

/** One parent's active children, through the source's own lookup when it has one. */
export async function childrenOf(
  source: ViewSource,
  workspaceId: string,
  parentId: string,
): Promise<readonly MirrorItem[]> {
  return (
    (await source.children?.(workspaceId, parentId)) ??
    (await source.workspaceItems(workspaceId)).filter((item) => item.parentId === parentId)
  );
}
