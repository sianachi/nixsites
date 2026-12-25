import { createContext } from 'react';

/** Show a checklist or board with fewer controls without remounting it or changing saved settings. */
export const SimpleViewContext = createContext<'simple' | 'guided' | null>(null);
