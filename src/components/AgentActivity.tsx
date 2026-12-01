import { createContext } from 'react';

// Streaming text is transient UI state. Only the final reply enters Yjs and undo history.
export type AgentActivity = { turnId: string; stage: string; message: string };
export const AgentActivityContext = createContext<AgentActivity | null>(null);
