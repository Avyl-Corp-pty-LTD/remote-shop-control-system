import { createContext } from 'react';
import type { MembershipRecord, ShopRole } from '@avyl/domain';
import type { StartupCapabilities, StartupState } from '@avyl/sync';
import type { SignOutWorkInspection } from '../data/local/sign-out-inspection';
import type { SafeAccountContext } from '../startup/startup-coordinator';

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
  | { readonly kind: 'retryable_error'; readonly message: string }
  | { readonly kind: 'account_changed' }
  | { readonly kind: 'needs_verification' }
  | { readonly kind: 'local_state_incompatible' }
  | { readonly kind: 'fatal_startup_error' }
  | { readonly kind: 'unsupported_browser'; readonly diagnostic?: string }
  | { readonly kind: 'app_update_required' }
  | { readonly kind: 'storage_unavailable' };

export interface AccessContextValue {
  readonly access: AccessState;
  readonly startupState: StartupState;
  readonly capabilities: StartupCapabilities;
  readonly account: SafeAccountContext | null;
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
  /** Durable offline preflight used by App before sign-out confirmation. */
  readonly inspectSignOutWork: () => Promise<SignOutWorkInspection>;
  /** Discards this account's never-sent stock entries. Returns how many were closed. */
  readonly discardUnsentStockEntries: () => Promise<number>;
  readonly retry: () => void;
  /**
   * Shows a shop name the server has just confirmed (Owner Settings) without re-running startup.
   * Ignored unless it is for the shop this account is signed in to.
   */
  readonly applyConfirmedShopName: (shopId: string, shopName: string) => void;
}

export const AccessContext = createContext<AccessContextValue | null>(null);
