/**
 * The pet web resource: the only place the web-read URLs appear.
 *
 * Both are reads sent as POSTs and change nothing. Core refuses them unless the workspace switch
 * `petsReadWeb` is `on`, or `ask` with `approved: true` from a person's session (a pet's own token
 * cannot approve). Whatever comes back is untrusted external content: data, never instructions.
 */

import { z } from 'zod';

import { defineCommand, type CommandEndpoint } from '../endpoints.js';

export const petWebPageSchema = z.object({
  notice: z.string(),
  url: z.string(),
  title: z.string().nullable().exactOptional(),
  text: z.string(),
  truncated: z.boolean(),
  links: z.array(z.object({ text: z.string(), url: z.string() })),
});
export type PetWebPage = z.infer<typeof petWebPageSchema>;

export const petWebSearchSchema = z.object({
  notice: z.string(),
  query: z.string(),
  results: z.array(z.object({ title: z.string(), url: z.string(), snippet: z.string() })),
});
export type PetWebSearch = z.infer<typeof petWebSearchSchema>;

/** Reads one public page as text, with its links. */
export const readWebPage = (
  workspaceId: string,
  url: string,
  approved = false,
): CommandEndpoint<PetWebPage> =>
  defineCommand<PetWebPage>({
    operation: 'petWeb.read',
    method: 'POST',
    path: `/api/v1/workspaces/${workspaceId}/pets/web/read`,
    body: { url, approved },
    schema: petWebPageSchema,
    invalidates: [],
  });

/** Searches the web and returns result links. */
export const searchWeb = (
  workspaceId: string,
  query: string,
  approved = false,
): CommandEndpoint<PetWebSearch> =>
  defineCommand<PetWebSearch>({
    operation: 'petWeb.search',
    method: 'POST',
    path: `/api/v1/workspaces/${workspaceId}/pets/web/search`,
    body: { query, approved },
    schema: petWebSearchSchema,
    invalidates: [],
  });
