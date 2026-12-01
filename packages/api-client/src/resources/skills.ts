import {
  defineCommand,
  defineQuery,
  type CommandEndpoint,
  type QueryEndpoint,
} from '../endpoints.js';
import { noContentSchema } from '../schemas/index.js';
import {
  skillDetailSchema,
  skillListSchema,
  type SkillDetail,
  type SkillInput,
  type SkillSummary,
} from '../schemas/skills.js';

/** Skills for pets: a workspace library, the caller's personal library, and what a chat enables. */
const base = (workspaceId?: string): string =>
  workspaceId === undefined
    ? '/api/v1/me/skills'
    : `/api/v1/workspaces/${encodeURIComponent(workspaceId)}/skills`;
const libraryKey = (workspaceId?: string): readonly string[] =>
  workspaceId === undefined ? ['me', 'skills'] : ['workspaces', workspaceId, 'skills'];
const itemKey = (itemId: string): readonly string[] => ['items', itemId, 'skills'];

/** The workspace library, or the caller's personal library when no workspace is given. */
export const list = (workspaceId?: string): QueryEndpoint<SkillSummary[]> =>
  defineQuery({
    operation: workspaceId === undefined ? 'skills.listMine' : 'skills.list',
    path: base(workspaceId),
    schema: skillListSchema,
    cacheKey: libraryKey(workspaceId),
  });

export const get = (id: string, workspaceId?: string): QueryEndpoint<SkillDetail> =>
  defineQuery({
    operation: 'skills.get',
    path: `${base(workspaceId)}/${encodeURIComponent(id)}`,
    schema: skillDetailSchema,
    cacheKey: [...libraryKey(workspaceId), id],
  });

/** Adds a skill; Core reads the front matter and refuses a bad or non-text skill. */
export const create = (input: SkillInput, workspaceId?: string): CommandEndpoint<SkillDetail> =>
  defineCommand({
    operation: 'skills.create',
    method: 'POST',
    path: base(workspaceId),
    schema: skillDetailSchema,
    body: input,
    invalidates: [libraryKey(workspaceId)],
  });

export const remove = (id: string, workspaceId?: string): CommandEndpoint<undefined> =>
  defineCommand({
    operation: 'skills.remove',
    method: 'DELETE',
    path: `${base(workspaceId)}/${encodeURIComponent(id)}`,
    schema: noContentSchema,
    // Deleting a skill takes it off every chat that enabled it.
    invalidates: [libraryKey(workspaceId), ['items']],
  });

/** Copies one of the caller's personal skills into a workspace library; the copy is independent. */
export const copyToWorkspace = (
  workspaceId: string,
  personalSkillId: string,
): CommandEndpoint<SkillDetail> =>
  defineCommand({
    operation: 'skills.copy',
    method: 'POST',
    path: `${base(workspaceId)}/copy`,
    schema: skillDetailSchema,
    body: { personalSkillId },
    invalidates: [libraryKey(workspaceId)],
  });

/** The skills enabled on an item that the caller's pets may use. */
export const enabled = (itemId: string): QueryEndpoint<SkillSummary[]> =>
  defineQuery({
    operation: 'skills.enabled',
    path: `/api/v1/items/${encodeURIComponent(itemId)}/skills`,
    schema: skillListSchema,
    cacheKey: itemKey(itemId),
  });

/** Replaces the skills the caller enables on an item. */
export const setEnabled = (itemId: string, skillIds: string[]): CommandEndpoint<SkillSummary[]> =>
  defineCommand({
    operation: 'skills.setEnabled',
    method: 'PUT',
    path: `/api/v1/items/${encodeURIComponent(itemId)}/skills`,
    schema: skillListSchema,
    body: { skillIds },
    invalidates: [itemKey(itemId)],
  });
