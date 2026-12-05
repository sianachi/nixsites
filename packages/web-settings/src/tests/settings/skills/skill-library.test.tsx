import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { SkillLibrary } from '../../../settings/skills/skill-library';
import { readSkill } from '../../../settings/skills/skill-files';

const query = vi.fn();
const execute = vi.fn();
// One client for every render, as in the app, so the list loads once per mount.
const client = { query, execute };
vi.mock('@nix/web-platform/api/api-client-provider', () => ({
  useApiClient: () => client,
}));
vi.mock('@nix/web-workspaces/workspaces/workspace-context', () => ({
  useWorkspace: () => ({ workspaceId: 'workspace-1' }),
}));

const row = {
  id: 'skill-1',
  name: 'house-style',
  description: 'Use the house style',
  scope: 'personal',
  fileCount: 1,
  createdAt: '2026-11-30T10:00:00Z',
};
const detail = {
  ...row,
  instructions: 'Write short sentences.',
  files: [{ path: 'a.txt', text: 'x' }],
};

function file(path: string, text: string, folder = false): File {
  const made = new File([text], path.split('/').pop() ?? path);
  if (folder) Object.defineProperty(made, 'webkitRelativePath', { value: path });
  return made;
}

describe('skill library', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    query.mockImplementation((endpoint: { operation: string }) =>
      Promise.resolve(endpoint.operation === 'skills.get' ? detail : [row]),
    );
  });

  it('lists the personal skills and shows one skill on request', async () => {
    render(<SkillLibrary scope="personal" />);
    expect(await screen.findByText('Use the house style · 1 file')).toBeVisible();
    const view = screen.getByRole('button', { name: 'View house-style' });
    expect(view).toHaveTextContent(/^View$/);
    await userEvent.click(view);
    expect(await screen.findByText('Write short sentences.')).toBeVisible();
    expect(screen.getByText('a.txt')).toBeVisible();
    expect(screen.getByRole('button', { name: 'Hide house-style' })).toHaveAttribute(
      'aria-expanded',
      'true',
    );
  });

  it('offers another try when the skills cannot be loaded, not an endless wait', async () => {
    query.mockRejectedValueOnce(new Error('offline'));
    render(<SkillLibrary scope="personal" />);
    expect(await screen.findByRole('alert')).toHaveTextContent('could not be loaded');
    expect(screen.queryByText('Loading skills…')).toBeNull();
    await userEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByText('house-style')).toBeVisible();
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('copies a personal skill into the current workspace, which needs no link back to it', async () => {
    execute.mockResolvedValueOnce(detail);
    render(<SkillLibrary scope="personal" />);
    await userEvent.click(
      await screen.findByRole('button', { name: 'Copy to this workspace: house-style' }),
    );
    expect(await screen.findByRole('status')).toHaveTextContent('Copied');
    expect(execute.mock.calls[0]?.[0]).toMatchObject({
      path: '/api/v1/workspaces/workspace-1/skills/copy',
      body: { personalSkillId: 'skill-1' },
    });
  });

  it('says what deleting costs before it happens and keeps focus on the safe answer', async () => {
    render(<SkillLibrary scope="workspace" />);
    await userEvent.click(await screen.findByRole('button', { name: 'Delete house-style' }));
    expect(execute).not.toHaveBeenCalled();
    expect(screen.getByText('This cannot be undone. Chats that use it will stop.')).toBeVisible();
    const keep = screen.getByRole('button', { name: 'Keep house-style' });
    expect(keep).toHaveFocus();
    await userEvent.keyboard('{Enter}');
    expect(screen.queryByRole('button', { name: 'Delete for good: house-style' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Delete house-style' })).toHaveFocus();
    expect(execute).not.toHaveBeenCalled();
  });

  it('deletes a skill after the second press and moves focus to a control that remains', async () => {
    execute.mockResolvedValueOnce(undefined);
    render(<SkillLibrary scope="workspace" />);
    await userEvent.click(await screen.findByRole('button', { name: 'Delete house-style' }));
    query.mockResolvedValue([]);
    await userEvent.click(screen.getByRole('button', { name: 'Delete for good: house-style' }));
    expect(await screen.findByText('Deleted “house-style”.')).toBeVisible();
    expect(execute.mock.calls[0]?.[0]).toMatchObject({
      method: 'DELETE',
      path: '/api/v1/workspaces/workspace-1/skills/skill-1',
    });
    expect(screen.getByText('No skills yet.')).toBeVisible();
    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'Add files' })).toHaveFocus();
    });
    expect(screen.queryByRole('button', { name: /Copy to this workspace/ })).toBeNull();
  });

  it('says a skill is being added while the upload runs', async () => {
    let finish: (value: unknown) => void = () => undefined;
    execute.mockReturnValueOnce(
      new Promise((resolve) => {
        finish = resolve;
      }),
    );
    render(<SkillLibrary scope="workspace" />);
    await screen.findByText('house-style');
    fireEvent.change(screen.getByTestId('skill-files'), {
      target: { files: [file('SKILL.md', 'body')] },
    });
    expect(await screen.findByText('Adding…')).toBeVisible();
    finish(detail);
    expect(await screen.findByText('Added “house-style”.')).toBeVisible();
  });

  it('adds the workspace skill from picked files and says why Core refused one', async () => {
    execute.mockRejectedValueOnce(new Error('A skill with that name is already in this library.'));
    render(<SkillLibrary scope="workspace" />);
    await screen.findByText('house-style');
    fireEvent.change(screen.getByTestId('skill-files'), {
      target: { files: [file('SKILL.md', '---\nname: x\ndescription: y\n---\nbody')] },
    });
    expect(await screen.findByRole('alert')).toHaveTextContent('already in this library');
    expect(execute.mock.calls[0]?.[0]).toMatchObject({
      path: '/api/v1/workspaces/workspace-1/skills',
      body: { skillMd: '---\nname: x\ndescription: y\n---\nbody', files: [] },
    });
  });
});

describe('reading a picked skill', () => {
  it('strips the folder name and keeps reference files as text', async () => {
    const skill = await readSkill([
      file('pdf-tips/SKILL.md', 'main', true),
      file('pdf-tips/notes/a.txt', 'reference', true),
    ]);
    expect(skill).toEqual({ skillMd: 'main', files: [{ path: 'notes/a.txt', text: 'reference' }] });
  });

  it('refuses a pick without SKILL.md and a file that is not text', async () => {
    await expect(readSkill([file('a.txt', 'x')])).rejects.toThrow('SKILL.md');
    const binary = new File([new Uint8Array([0xff, 0xfe, 0x00])], 'logo.png');
    await expect(readSkill([file('SKILL.md', 'main'), binary])).rejects.toThrow('not a text file');
  });
});
