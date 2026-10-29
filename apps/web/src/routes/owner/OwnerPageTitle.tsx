import { useContext, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { OwnerTitleSlot } from './owner-title-slot';

/**
 * The one compact LUNA page title. Each page owns its text; the shell owns where it sits, so a
 * page never renders a second title of its own.
 */
export function OwnerPageTitle({ children }: { readonly children: ReactNode }) {
  const slot = useContext(OwnerTitleSlot);
  const title = <h1 className="luna-page-title">{children}</h1>;
  return slot ? createPortal(title, slot) : title;
}
