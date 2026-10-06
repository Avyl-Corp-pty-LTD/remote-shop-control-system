/** Small pure helper proving the domain package has no application dependencies. */
export function isNonEmptyText(value: string): boolean {
  return value.trim().length > 0;
}

export type ShopRole = 'owner' | 'worker';

export interface MembershipRecord {
  readonly id: string;
  readonly shopId: string;
  readonly shopName: string;
  readonly role: ShopRole;
  readonly revokedAt: string | null;
}

export type AccessResolution =
  | { readonly kind: 'owner_ready'; readonly membership: MembershipRecord }
  | { readonly kind: 'worker_ready'; readonly membership: MembershipRecord }
  | { readonly kind: 'no_membership' }
  | { readonly kind: 'revoked'; readonly membership: MembershipRecord }
  | { readonly kind: 'ambiguous' };

/** Resolve from authoritative membership rows; ambiguous active authority fails closed. */
export function resolveAccess(memberships: readonly MembershipRecord[]): AccessResolution {
  const active = memberships.filter((membership) => membership.revokedAt === null);
  if (active.length > 1) return { kind: 'ambiguous' };
  if (active.length === 1) {
    const membership = active[0]!;
    return membership.role === 'owner'
      ? { kind: 'owner_ready', membership }
      : { kind: 'worker_ready', membership };
  }

  const revoked = memberships.find((membership) => membership.revokedAt !== null);
  return revoked ? { kind: 'revoked', membership: revoked } : { kind: 'no_membership' };
}

export type SessionState = 'open' | 'active' | 'closing' | 'closed';

export const SESSION_TRANSITIONS: Readonly<Record<SessionState, readonly SessionState[]>> = {
  open: ['active'],
  active: ['closing'],
  closing: ['active', 'closed'],
  closed: [],
};

export function canTransition(from: SessionState, to: SessionState): boolean {
  return SESSION_TRANSITIONS[from].includes(to);
}

export function nextStates(state: SessionState): readonly SessionState[] {
  return SESSION_TRANSITIONS[state];
}

/** Johannesburg business date for an authoritative ISO timestamp. */
export function businessDateOf(openedAt: string | Date): string {
  const date = openedAt instanceof Date ? openedAt : new Date(openedAt);
  if (Number.isNaN(date.getTime())) throw new RangeError('Invalid opened_at timestamp.');
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Africa/Johannesburg',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(date);
  const values = Object.fromEntries(parts.map(({ type, value }) => [type, value]));
  return `${values.year}-${values.month}-${values.day}`;
}
