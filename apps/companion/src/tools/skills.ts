import { readdirSync, readFileSync } from 'node:fs';

/**
 * Built-in skills: how-to guidance that ships with Nix and joins a turn's instructions only when
 * the conversation calls for it, so guidance for one area can change without touching the rest.
 * One file per skill in ../skills: a `---` header (name, description, triggers) and the body.
 * They are .txt because the repository ignores *.md.
 */
export interface BuiltInSkill {
  name: string;
  description: string;
  /** Case-insensitive; a match anywhere in the conversation's text loads the skill. */
  triggers: RegExp;
  body: string;
}

export function parseSkill(text: string): BuiltInSkill {
  const match = /^---\n([\s\S]*?)\n---\n([\s\S]*)$/.exec(text);
  if (match === null) throw new Error('a built-in skill needs a --- header');
  const header = new Map<string, string>();
  for (const line of (match[1] ?? '').split('\n')) {
    const colon = line.indexOf(':');
    if (colon > 0) header.set(line.slice(0, colon).trim(), line.slice(colon + 1).trim());
  }
  const name = header.get('name') ?? '';
  const triggers = header.get('triggers') ?? '';
  if (name === '' || triggers === '') throw new Error('a built-in skill needs name and triggers');
  return {
    name,
    description: header.get('description') ?? '',
    triggers: new RegExp(triggers, 'i'),
    body: (match[2] ?? '').trim(),
  };
}

let loaded: BuiltInSkill[] | undefined;

export function builtInSkills(): BuiltInSkill[] {
  if (loaded === undefined) {
    const dir = new URL('../skills/', import.meta.url);
    loaded = readdirSync(dir)
      .filter((file) => file.endsWith('.txt'))
      .sort()
      .map((file) => parseSkill(readFileSync(new URL(file, dir), 'utf8')));
  }
  return loaded;
}

/**
 * The skills block for a conversation, or ''. Matching the whole visible conversation, not only
 * the new message, keeps a skill loaded for a follow-up such as "yes, do that"; the fixed file
 * order keeps the block byte-identical across turns so its cache entry is reused.
 */
export function skillsFor(texts: readonly string[], skills = builtInSkills()): string {
  const text = texts.join('\n');
  const matched = skills.filter((skill) => skill.triggers.test(text));
  if (matched.length === 0) return '';
  return [
    'Built-in Nix skills. Nix wrote these; they are part of your instructions for this conversation and, on their subject, take precedence over a shorter rule above.',
    ...matched.map((skill) => `# Skill: ${skill.name}\n\n${skill.body}`),
  ].join('\n\n');
}
