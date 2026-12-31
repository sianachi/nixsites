export type FollowUp =
  | { readonly label: string; readonly href: string }
  | { readonly label: string; readonly text: string };

const itemLink = /\[([^\]\n]{1,80})\]\((\/w\/[\w-]+\?item=[\w-]+)\)/g;
const SUMMARY_FROM = 900;

/** Next steps read off the reply itself, so nothing here asks a model: the pages it points to, the
 * last one first (a reply ends on what comes next), and what its shape invites. */
export function followUps(reply: string): readonly FollowUp[] {
  const links = new Map<string, string>();
  for (const [, title = '', href = ''] of reply.matchAll(itemLink)) {
    links.delete(href);
    links.set(href, title);
  }
  const lines = reply.split('\n');
  const listed = lines.filter((line) => /^\s*(?:[-*+]|\d+\.)\s+\S/.test(line)).length;
  const tabular =
    lines.some((line) => /^\s*\|.+\|/.test(line)) || /```openui-lang[\s\S]*\bTable\(/.test(reply);
  return [
    ...[...links]
      .reverse()
      .slice(0, 2)
      .map(([href, title]) => ({ label: `Open ${title}`, href })),
    ...(listed >= 2 || tabular
      ? [{ label: 'Turn this into tasks', text: 'Turn this into tasks' }]
      : []),
    ...(reply.length > SUMMARY_FROM ? [{ label: 'Summarise this', text: 'Summarise this' }] : []),
  ].slice(0, 3);
}
