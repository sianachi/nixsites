/** Reads a pet may run without a card in one turn (a cap on walking links). */
export const MAX_WEB_READS_WITHOUT_CARD = 10;

const URL_IN_TEXT = /https?:\/\/[^\s<>"'`)\]]+/g;
// shortcut: a fixed list of top-level domains for scheme-less addresses, extend it when a real address is missed.
const BARE_URL_IN_TEXT =
  /(?<![\w@./:-])(?:[a-z0-9-]+\.)+(?:com|org|net|io|dev|app|test|co|uk|edu|gov|ai|me|info|site|eu|de|fr|nl)(?::\d+)?(?:\/[^\s<>"'`)\]]*)?/gi;

/** Lower-case host, no fragment, no trailing slash: the form two spellings of one address share. */
export function webUrlKey(url: string): string {
  try {
    const u = new URL(url);
    u.hash = '';
    return u.href.replace(/\/$/, '');
  } catch {
    return url;
  }
}

/** An address the pet may read without a card: one the person typed, a search hit, or a link on a page already read. */
export function knownWebUrls(
  userTexts: readonly string[],
  webResults: readonly string[],
  /** Workspace reads made before the turn's first write: a whole-string address in a property value counts. */
  workspaceReads: readonly string[] = [],
): Set<string> {
  const known = new Set<string>();
  // Both spellings are kept: callers compare either the raw text or `webUrlKey`.
  const add = (url: string): void => {
    known.add(url);
    known.add(webUrlKey(url));
  };
  for (const text of userTexts) {
    for (const url of text.match(URL_IN_TEXT) ?? []) add(url.replace(/[.,;:!?]+$/, ''));
    for (const url of text.match(BARE_URL_IN_TEXT) ?? [])
      add(`https://${url.replace(/[.,;:!?]+$/, '')}`);
  }
  const walk = (value: unknown, key: string, inProps = false): void => {
    if (typeof value === 'string') {
      if (key === 'url' && /^https?:\/\//.test(value)) add(value);
      // shortcut: the result carries no field types, so any property value that is a bare address counts, not only url fields.
      else if (inProps && /^https?:\/\/\S+$/.test(value)) add(value);
    } else if (Array.isArray(value))
      value.forEach((entry) => {
        walk(entry, key, inProps);
      });
    else if (value !== null && typeof value === 'object')
      for (const [k, entry] of Object.entries(value)) walk(entry, k, inProps || k === 'properties');
  };
  for (const result of [...webResults, ...workspaceReads]) {
    try {
      walk(JSON.parse(result), '');
    } catch {
      // not JSON: nothing to learn from it
    }
  }
  return known;
}

/** What the web gate needs from a conversation's tool calls. */
export interface WebGateTool {
  arguments: string;
  status: string;
  result?: string | null | undefined;
}

/**
 * The web gate's context: addresses the conversation holds and the page reads already taken.
 * Workspace reads count only until the first write (after one, a pet could have written an address and read it back).
 * `isReadOnly` says whether a call's raw arguments never write.
 */
export function webGateContext(
  tools: readonly WebGateTool[],
  userTexts: readonly string[],
  isReadOnly: (rawArguments: string) => boolean,
  // Other thread participants can leave links in workspace data between turns.
  { trustWorkspaceLinks = true }: { trustWorkspaceLinks?: boolean } = {},
): { webKnownUrls: Set<string>; webReadsWithoutCard: number } {
  const operationOf = (raw: string): string => {
    try {
      const op = (JSON.parse(raw) as { operation?: unknown }).operation;
      return typeof op === 'string' ? op : '';
    } catch {
      return '';
    }
  };
  const web = tools.filter((t) => ['web_search', 'web_read'].includes(operationOf(t.arguments)));
  const workspaceReads: string[] = [];
  for (const t of tools) {
    if (!trustWorkspaceLinks || !isReadOnly(t.arguments)) break;
    if (t.status === 'completed' && !web.includes(t)) workspaceReads.push(t.result ?? '');
  }
  return {
    webKnownUrls: knownWebUrls(
      userTexts,
      web.filter((t) => t.status === 'completed').map((t) => t.result ?? ''),
      workspaceReads,
    ),
    webReadsWithoutCard: web.filter(
      (t) => operationOf(t.arguments) === 'web_read' && t.status === 'completed',
    ).length,
  };
}
