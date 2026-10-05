import { createContext } from 'react';
import type { Session } from '@supabase/supabase-js';
import type { MembershipRecord, ShopRole } from '@avyl/domain';

export type AccessState =
  | { readonly kind: 'loading' }
  | { readonly kind: 'configuration_error'; readonly message: string }
  | { readonly kind: 'unauthenticated' }
  | { readonly kind: 'offline_blocked' }
  | { readonly kind: 'auth_failure' }
  | { readonly kind: 'owner_ready'; readonly membership: MembershipRecord }
  | { readonly kind: 'worker_ready'; readonly membership: MembershipRecord }
  | {
      readonly kind: 'offline_unverified';
      readonly role: ShopRole;
      readonly shopId: string;
      readonly verifiedAt: string;
    }
  | { readonly kind: 'no_active_membership' }
  | { readonly kind: 'revoked' }
  | { readonly kind: 'ambiguous' }
  | { readonly kind: 'retryable_error'; readonly message: string };

export interface AccessContextValue {
  readonly access: AccessState;
  readonly session: Session | null;
  readonly signOutError: string | null;
  readonly signIn: (
    email: string,
    password: string,
  ) => Promise<
    | 'ok'
    | 'configuration'
    | 'offline'
    | 'invalid_credentials'
    | 'rate_limited'
    | 'server_error'
    | 'auth_error'
  >;
  readonly signOut: () => Promise<void>;
  readonly retry: () => void;
}

export const AccessContext = createContext<AccessContextValue | null>(null);
