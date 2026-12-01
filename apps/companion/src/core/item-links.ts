const U = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';
const UUID = new RegExp(U, 'gi');
const LINK = new RegExp(`/w/(${U})\\?item=(${U})`, 'gi');
// The host a model wrote before an item link; it is never told one it may make up.
const HOST = new RegExp(`https?://[^\\s/()\\[\\]<>"']+(?=/w/${U}\\?item=${U})`, 'gi');
const MD_LINK = /\[([^\]]*)\]\(([^)]*)\)/g;

/** The ids a turn has really seen: anything uuid-shaped in its tool results, messages and input. */
export function seenIds(...sources: string[]): Set<string> {
  const seen = new Set<string>();
  for (const s of sources) for (const m of s.matchAll(UUID)) seen.add(m[0].toLowerCase());
  return seen;
}

/** The link target for an item id, or null. The workspace is always the turn's own. A model
 * blends the shared time prefix of version 7 ids, so an unseen id is mapped to the one seen id
 * with the same last 12 hex characters. */
function repair(id: string, workspaceId: string, seen: Set<string>): string | null {
  const own = id.toLowerCase();
  let found: string | undefined = seen.has(own) ? own : undefined;
  if (found === undefined) {
    const same = [...seen].filter((s) => s.slice(-12) === own.slice(-12));
    if (same.length === 1) found = same[0];
  }
  return found === undefined ? null : `/w/${workspaceId}?item=${found}`;
}

/** Rewrites item links in a final answer so each opens a readable item: a markdown link to an
 * unknown item keeps its text only; an unknown target elsewhere (openui) is left as written.
 * A markdown link loses any host (the app opens the path itself); a bare link gets `origin`,
 * the install's real address, in place of whatever host was written. */
export function fixItemLinks(
  text: string,
  workspaceId: string,
  seen: Set<string>,
  origin = '',
): string {
  if (workspaceId === '' || !text.includes('/w/')) return text;
  const fix = (url: string) => {
    let dropped = false;
    const out = url.replace(LINK, (whole, _ws: string, id: string) => {
      const r = repair(id, workspaceId, seen);
      if (r === null) dropped = true;
      return r ?? whole;
    });
    return { out, dropped };
  };
  return text
    .replace(MD_LINK, (whole, label: string, url: string) => {
      if (!url.includes('/w/')) return whole;
      const { out, dropped } = fix(url.replace(HOST, ''));
      return dropped ? label : `[${label}](${out})`;
    })
    .replace(LINK, (whole, _ws: string, id: string) => repair(id, workspaceId, seen) ?? whole)
    .replace(HOST, origin);
}
