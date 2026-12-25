/**
 * The demo companion has no model. Work from the visible text and prefer a verbatim
 * line to guessing a missing task or person. Nothing here reads or sends workspace data.
 */
export type DemoGrouping = 'person' | 'section' | 'status';
export interface DemoPlanRow {
  readonly title: string;
  readonly group: string;
  readonly done: boolean;
}
export interface DemoPlan {
  readonly grouping: DemoGrouping;
  readonly rows: readonly DemoPlanRow[];
}

const person =
  /^(@?[\p{L}][\p{L}’'-]*)\s+(?:(?:will|can|should|needs? to|is going to|(?:is|has|have)(?=\s+(?:already |bringing|packed|picking up|finished|completed|packing)))\s+|(?=(?:already )?(?:packed|brought|brings|completed|finished)\b))/iu;
const label = /^([^:\n]{1,36}):(?:\s+|$)/u;
const marker = /^(?:[-*+•]\s+|\d+[.)]\s+)/u;
// An editor-created task can still contain a pasted Markdown tick on a continued line.
const tick = /^(?:\[([xX ])\]\s*)+/u;
const cargo =
  /^(?:(?:will|is|has|have)\s+)?(?:already\s+)?(?:bring(?:s|ing)?|brought|pack(?:ed|ing)?|pick(?:ing)? up)\s+(?:the\s+)?/iu;
const completed = /^(?:(?:has|have)\s+)?(?:already\s+)?(?:packed|brought|completed|finished)\s+/iu;

function who(name: string): string {
  const clean = name.replace(/^@/u, '');
  return /^(?:I|me|we|you)$/iu.test(clean) ? 'You' : clean;
}

function capitalize(text: string): string {
  return text.replace(/^\p{Ll}/u, (letter) => letter.toUpperCase());
}

/** Each line or sentence is an idea. Split short lists and explicit assignments inside it. */
export function planNote(text: string): DemoPlan {
  const ideas = new Map<string, { title: string; group: string; done: boolean }>();
  const context: string[] = [];
  let heading = '';
  let sections = false;
  for (const line of text.split(/\r?\n/u)) {
    const plain = line.trim().replace(/\s+/gu, ' ').replace(marker, '').replaceAll('**', '').trim();
    const headingMatch = /^(?:#{1,6}\s+(.{1,36})|([^:]{1,36}):)$/u.exec(plain);
    if (headingMatch) {
      heading = headingMatch[1] ?? headingMatch[2] ?? '';
      sections = true;
      continue;
    }
    for (const sentence of plain.split(/(?:[.!?。！？](?=\s|$)|;)\s*/u)) {
      const checked = tick.exec(sentence);
      const body = sentence.replace(tick, '').trim();
      if (!body) continue;
      // Meeting details and contingencies give a plan context without becoming errands.
      if (/^(?:we['’]re meeting\b|if .+,|(?:where|when):\s)/iu.test(body)) {
        context.push(body);
        continue;
      }
      let group = heading;
      let done = checked?.[1]?.toLowerCase() === 'x';
      const parts = body.split(/(?:,\s+(?:and\s+)?|\s+and\s+)/iu);
      for (const part of parts) {
        let task = part
          .trim()
          .replace(/['’]ll\s+/iu, ' will ')
          .replace(/['’]s\s+(?=(?:bringing|picking up|packing)\b)/iu, ' is ');
        const assigned = label.exec(task) ?? person.exec(task) ?? /^@(\S+)\s+/u.exec(task);
        if (assigned?.[1]) {
          group = who(assigned[1]);
          task = task.slice(assigned[0].length);
          done = checked?.[1]?.toLowerCase() === 'x';
        }
        task = task.replace(/^(?:please|(?:i|we) (?:want|need) to|remember to|to do:?)\s+/iu, '');
        if (completed.test(task)) done = true;
        else if (cargo.test(task)) done = checked?.[1]?.toLowerCase() === 'x';
        const title = capitalize(task.replace(cargo, '').replace(completed, '').trim());
        if (!title) continue;
        const key = JSON.stringify([group.toLowerCase(), title.toLowerCase()]);
        if (!ideas.has(key) || done) ideas.set(key, { title, group, done });
      }
    }
  }

  const rows = [...ideas.values()];
  if (!rows.length) {
    for (const title of context) rows.push({ title, group: '', done: false });
  }
  const named = rows.some((row) => row.group !== '' && row.group !== 'You');
  const multipleGroups = new Set(rows.map((row) => row.group)).size > 1;
  const grouping = sections ? (multipleGroups ? 'section' : 'status') : named ? 'person' : 'status';
  return {
    grouping,
    rows: rows.map((row) => ({
      ...row,
      group:
        grouping === 'status'
          ? row.done
            ? 'Done'
            : 'To do'
          : row.group || (sections ? 'Other' : 'You'),
    })),
  };
}
