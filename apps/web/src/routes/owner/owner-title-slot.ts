import { createContext } from 'react';

/**
 * Where the Owner shell shows a page's title: the header row, beside search and the utilities.
 * Null (Home dashboard views, pages rendered outside the shell) keeps the title in place.
 */
export const OwnerTitleSlot = createContext<HTMLElement | null>(null);
