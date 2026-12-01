import { createContext } from 'react';

/** The workspaces a block may link into: the conversation's, or the artifact's own. */
export const OpenUiScope = createContext<readonly string[]>([]);
