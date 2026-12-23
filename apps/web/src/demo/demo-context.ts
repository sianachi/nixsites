import { createContext, type ReactNode } from 'react';

/** The offline demo uses scripted replies and must never ask visitors for a provider key. */
export const DemoContext = createContext(false);

export const DemoGuideContext = createContext<ReactNode>(null);
