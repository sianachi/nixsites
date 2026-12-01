import type { SkillInput } from '@nix/api-client';

/** The most a single reference file may weigh before it is refused without reading it. */
const MAX_FILE_BYTES = 300 * 1024;

const decoder = new TextDecoder('utf-8', { fatal: true });

/** The picked path with the folder's own name removed, so SKILL.md sits at the top. */
function relativePaths(files: readonly File[]): string[] {
  const paths = files.map((file) => file.webkitRelativePath || file.name);
  const roots = new Set(paths.map((path) => path.split('/')[0]));
  return roots.size === 1 && paths.every((path) => path.includes('/'))
    ? paths.map((path) => path.slice(path.indexOf('/') + 1))
    : paths;
}

/**
 * Reads a picked folder or set of files into a skill: SKILL.md plus text reference files. A file that
 * is not valid text is refused by name, because nothing in a skill is ever run.
 */
export async function readSkill(files: readonly File[]): Promise<SkillInput> {
  const paths = relativePaths(files);
  const main = paths.indexOf('SKILL.md');
  if (main < 0) throw new Error('Pick a folder or files that include a SKILL.md at the top.');
  const input: SkillInput = { skillMd: '', files: [] };
  for (const [index, file] of files.entries()) {
    const path = paths[index] ?? file.name;
    if (file.size > MAX_FILE_BYTES) throw new Error(`${path} is too large for a skill.`);
    let text: string;
    try {
      text = decoder.decode(await file.arrayBuffer());
    } catch {
      throw new Error(`${path} is not a text file. Only text files can be added.`);
    }
    if (index === main) input.skillMd = text;
    else input.files.push({ path, text });
  }
  return input;
}
