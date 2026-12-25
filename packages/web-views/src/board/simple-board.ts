import { createContext } from 'react';

/** Keep the board mounted when its host reveals the full set of project tools. */
export const SimpleBoardContext = createContext<'simple' | 'guided' | null>(null);
