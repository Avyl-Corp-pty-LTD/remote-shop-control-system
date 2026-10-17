import { useCallback, useEffect, useRef } from 'react';
import { useAccess } from '../../auth/useAccess';

type OwnerOnlineState = { readonly canSync: boolean };

export function assertOwnerOnline(state?: OwnerOnlineState): void {
  if (typeof navigator !== 'undefined' && !navigator.onLine) throw new Error('owner_offline');
  if (!state?.canSync) throw new Error('owner_offline');
}

export function useOwnerOnlineGuard() {
  const { capabilities } = useAccess();
  const latest = useRef({ canSync: capabilities.canSync });
  useEffect(() => {
    latest.current = { canSync: capabilities.canSync };
  }, [capabilities.canSync]);
  return useCallback(() => assertOwnerOnline(latest.current), []);
}
