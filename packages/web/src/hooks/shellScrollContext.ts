import { createContext, type RefObject } from 'react';

/**
 * The app shell's scroll container.
 *
 * The window never scrolls in Atlas: `App.tsx` pins the shell to 100vh and
 * scrolls an inner Box. A list virtualised against `window` therefore never
 * heard a scroll event and rendered only its first screen of rows — the rest
 * of a long table was blank space.
 *
 * Its own module so the shell can provide it without importing
 * @tanstack/react-virtual (about 9 KB gz) into the startup bundle.
 */
export const ShellScrollContext = createContext<RefObject<HTMLElement | null> | null>(null);
