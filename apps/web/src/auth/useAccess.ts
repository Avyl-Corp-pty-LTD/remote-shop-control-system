import { useContext } from 'react';
import { AccessContext } from './access-context';

export function useAccess() {
  const value = useContext(AccessContext);
  if (!value) throw new Error('useAccess must be used inside AccessProvider.');
  return value;
}
