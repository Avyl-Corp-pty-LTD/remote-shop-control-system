import {
  isWorkerExpenseCategory,
  workerExpenseCanonicalDescription,
  type WorkerExpenseCategoryCode,
} from '@avyl/sync-contracts';
import type { OutboxRecord } from '@avyl/sync';
import { canonicalizeUuid } from '@avyl/sync';
import type { ExpenseAttemptRecord, ShopLocalDatabase } from './database';
import { authContextSchema, liveAuthIdentityMatches } from './auth-context';
import {
  enqueueOperation,
  OfflineEnqueueDeniedError,
  type OfflineEnqueueAuthorization,
} from './outbox-repository';
import { classifyLocalStorageError, StorageUnavailableError } from './storage-errors';

const MAX_CENTS = 9_223_372_036_854_775_807n;

export class ExpenseAttemptInvalidError extends Error {
  readonly code = 'EXPENSE_ATTEMPT_INVALID';
  constructor(message = 'The expense draft is not valid.') {
    super(message);
    this.name = 'ExpenseAttemptInvalidError';
  }
}

/** The same attemptId was reused with different frozen content: start a new attempt. */
export class ExpenseAttemptConflictError extends Error {
  readonly code = 'EXPENSE_ATTEMPT_CONFLICT';
  constructor() {
    super('This attempt already holds a different expense. Start a new attempt.');
    this.name = 'ExpenseAttemptConflictError';
  }
}

export type ExpenseConfirmRefusalCode =
  | 'attempt_missing'
  | 'attempt_inconsistent'
  | 'membership_changed'
  | 'session_not_active'
  | 'not_permitted';

/** Confirm was refused before anything was saved: no sequence, outbox row or projection. */
export class ExpenseConfirmRefusedError extends Error {
  readonly code = 'EXPENSE_CONFIRM_REFUSED';
  readonly reason: ExpenseConfirmRefusalCode;
  constructor(reason: ExpenseConfirmRefusalCode) {
    super(`Expense confirm refused: ${reason}.`);
    this.name = 'ExpenseConfirmRefusedError';
    this.reason = reason;
  }
}

export interface PrepareExpenseAttemptInput {
  readonly shopId: string;
  readonly actorId: string;
  readonly attemptId: string;
  readonly membershipId: string;
  readonly sessionId: string;
  readonly categoryCode: WorkerExpenseCategoryCode;
  /** Required for Other; the canonical description is frozen from it here. */
  readonly note?: string;
  readonly amountCents: string;
}

export type PrepareExpenseAttemptResult =
  | { readonly kind: 'prepared'; readonly attempt: ExpenseAttemptRecord }
  | { readonly kind: 'existing'; readonly attempt: ExpenseAttemptRecord };

function key(shopId: string, actorId: string, attemptId: string): [string, string, string] {
  return [shopId, actorId, attemptId];
}

function sameFrozenContent(a: ExpenseAttemptRecord, b: ExpenseAttemptRecord): boolean {
  return (
    a.createdUnderMembershipId === b.createdUnderMembershipId &&
    a.sessionId === b.sessionId &&
    a.categoryCode === b.categoryCode &&
    a.description === b.description &&
    a.amountCents === b.amountCents &&
    a.paymentSource === b.paymentSource
  );
}

async function guarded<T>(work: () => Promise<T>): Promise<T> {
  try {
    return await work();
  } catch (error) {
    if (classifyLocalStorageError(error) === 'storage_unavailable')
      throw new StorageUnavailableError({ cause: error });
    throw error;
  }
}

/**
 * Creates the durable PREPARED draft (put-if-absent). The same (shop, actor,
 * attemptId) always resolves to the same operation ID, expense ID, frozen payload
 * and frozen session; a different payload under that identity is a conflict, never
 * an overwrite. PREPARED allocates no sequence and writes no outbox row.
 */
export async function prepareExpenseAttempt(
  db: ShopLocalDatabase,
  input: PrepareExpenseAttemptInput,
): Promise<PrepareExpenseAttemptResult> {
  const shopId = canonicalizeUuid(input.shopId, 'shopId');
  const actorId = canonicalizeUuid(input.actorId, 'actorId');
  const attemptId = canonicalizeUuid(input.attemptId, 'attemptId');
  const membershipId = canonicalizeUuid(input.membershipId, 'membershipId');
  const sessionId = canonicalizeUuid(input.sessionId, 'sessionId');
  if (!isWorkerExpenseCategory(input.categoryCode))
    throw new ExpenseAttemptInvalidError('Choose a category.');
  if (!/^[1-9]\d{0,18}$/u.test(input.amountCents) || BigInt(input.amountCents) > MAX_CENTS)
    throw new ExpenseAttemptInvalidError('Enter an amount above zero.');
  const description = workerExpenseCanonicalDescription(input.categoryCode, input.note);
  if (description === null) throw new ExpenseAttemptInvalidError('Add a short note.');
  const candidate: ExpenseAttemptRecord = {
    shopId,
    actorId,
    attemptId,
    createdUnderMembershipId: membershipId,
    sessionId,
    operationId: crypto.randomUUID(),
    expenseId: crypto.randomUUID(),
    categoryCode: input.categoryCode,
    description,
    amountCents: input.amountCents,
    paymentSource: 'till_cash',
    state: 'PREPARED',
    createdAt: new Date().toISOString(),
    queuedAt: null,
  };
  return guarded(() =>
    db.transaction('rw', [db.expenseAttempts, db.authContexts], async () => {
      const auth = authContextSchema.safeParse(await db.authContexts.get('current'));
      if (
        !auth.success ||
        auth.data.status !== 'authenticated' ||
        auth.data.userId !== actorId ||
        !liveAuthIdentityMatches(actorId)
      )
        throw new ExpenseAttemptInvalidError('This account is no longer signed in.');
      const existing = await db.expenseAttempts.get(key(shopId, actorId, attemptId));
      if (existing) {
        if (!sameFrozenContent(existing, candidate)) throw new ExpenseAttemptConflictError();
        return { kind: 'existing' as const, attempt: existing };
      }
      await db.expenseAttempts.add(candidate);
      return { kind: 'prepared' as const, attempt: candidate };
    }),
  );
}

export async function getExpenseAttempt(
  db: ShopLocalDatabase,
  rawShopId: string,
  rawActorId: string,
  rawAttemptId: string,
): Promise<ExpenseAttemptRecord | undefined> {
  const shopId = canonicalizeUuid(rawShopId, 'shopId');
  const actorId = canonicalizeUuid(rawActorId, 'actorId');
  const attemptId = canonicalizeUuid(rawAttemptId, 'attemptId');
  return db.expenseAttempts.get(key(shopId, actorId, attemptId));
}

/** The actor's own unfinished drafts. Another actor's drafts are never returned. */
export async function listPreparedExpenseAttempts(
  db: ShopLocalDatabase,
  rawShopId: string,
  rawActorId: string,
): Promise<ExpenseAttemptRecord[]> {
  const shopId = canonicalizeUuid(rawShopId, 'shopId');
  const actorId = canonicalizeUuid(rawActorId, 'actorId');
  const rows = await db.expenseAttempts
    .where('[shopId+actorId+state]')
    .equals([shopId, actorId, 'PREPARED'])
    .toArray();
  return rows.sort((a, b) => a.createdAt.localeCompare(b.createdAt));
}

export async function countPreparedExpenseAttempts(
  db: ShopLocalDatabase,
  rawActorId: string,
): Promise<number> {
  const actorId = canonicalizeUuid(rawActorId, 'actorId');
  return (await db.expenseAttempts.toArray()).filter(
    (row) => row.actorId === actorId && row.state === 'PREPARED',
  ).length;
}

/**
 * Discards a PREPARED draft. A QUEUED attempt is never cancellable here: its
 * outbox row exists and the cash may already have been taken.
 */
export async function cancelExpenseAttempt(
  db: ShopLocalDatabase,
  rawShopId: string,
  rawActorId: string,
  rawAttemptId: string,
): Promise<boolean> {
  const shopId = canonicalizeUuid(rawShopId, 'shopId');
  const actorId = canonicalizeUuid(rawActorId, 'actorId');
  const attemptId = canonicalizeUuid(rawAttemptId, 'attemptId');
  return guarded(() =>
    db.transaction('rw', db.expenseAttempts, async () => {
      const row = await db.expenseAttempts.get(key(shopId, actorId, attemptId));
      if (!row || row.state !== 'PREPARED') return false;
      await db.expenseAttempts.delete(key(shopId, actorId, attemptId));
      return true;
    }),
  );
}

export interface ConfirmExpenseAttemptResult {
  readonly operation: OutboxRecord;
  /** True when this attempt was already QUEUED: nothing was written. */
  readonly alreadyQueued: boolean;
}

/**
 * The durable Confirm. One Dexie read-write transaction: re-read the PREPARED row,
 * verify the current binding is the membership the attempt was created under,
 * require the frozen session to still be the cached ACTIVE session, run every
 * enqueue guard (account, enrolled device, 72-hour lease, clock rollback, update
 * policy, role-aware payload policy), allocate the device sequence, insert the
 * canonical outbox row with `clientCreatedAt` set at this commit, and mark the
 * attempt QUEUED. Any failure rolls back all of it. The cash may be taken only
 * after this resolves.
 */
export async function confirmExpenseAttempt(
  db: ShopLocalDatabase,
  input: {
    readonly shopId: string;
    readonly actorId: string;
    readonly attemptId: string;
    readonly authorization: OfflineEnqueueAuthorization;
  },
): Promise<ConfirmExpenseAttemptResult> {
  const shopId = canonicalizeUuid(input.shopId, 'shopId');
  const actorId = canonicalizeUuid(input.actorId, 'actorId');
  const attemptId = canonicalizeUuid(input.attemptId, 'attemptId');
  const frozen = await getExpenseAttempt(db, shopId, actorId, attemptId);
  if (!frozen) throw new ExpenseConfirmRefusedError('attempt_missing');
  if (frozen.state === 'QUEUED') {
    const queued = await db.outbox
      .where('[shopId+operationId]')
      .equals([shopId, frozen.operationId])
      .first();
    if (!queued || queued.actorId !== actorId)
      throw new ExpenseConfirmRefusedError('attempt_inconsistent');
    return { operation: queued, alreadyQueued: true };
  }
  let alreadyQueued = false;
  try {
    const operation = await enqueueOperation(
      db,
      {
        operationId: frozen.operationId,
        operationType: 'expense.record',
        payloadVersion: 2,
        shopId,
        actorId,
        shopSessionId: frozen.sessionId,
        timezone: 'Africa/Johannesburg',
        dependencyIds: [],
        payload: {
          expenseId: frozen.expenseId,
          categoryCode: frozen.categoryCode,
          description: frozen.description,
          amountCents: frozen.amountCents,
          paymentSource: frozen.paymentSource,
        },
        authorization: input.authorization,
      },
      {
        extraTables: [db.expenseAttempts],
        before: async () => {
          const row = await db.expenseAttempts.get(key(shopId, actorId, attemptId));
          if (!row) throw new ExpenseConfirmRefusedError('attempt_missing');
          if (!sameFrozenContent(row, frozen) || row.operationId !== frozen.operationId)
            throw new ExpenseConfirmRefusedError('attempt_inconsistent');
          if (row.state === 'QUEUED') {
            const queued = await db.outbox
              .where('[shopId+operationId]')
              .equals([shopId, row.operationId])
              .first();
            if (!queued || queued.actorId !== actorId)
              throw new ExpenseConfirmRefusedError('attempt_inconsistent');
            alreadyQueued = true;
            return queued;
          }
          if (input.authorization.membershipId !== row.createdUnderMembershipId)
            throw new ExpenseConfirmRefusedError('membership_changed');
          const session = await db.sessions.get(row.sessionId);
          if (!session || session.shopId !== shopId || session.state !== 'active')
            throw new ExpenseConfirmRefusedError('session_not_active');
          return undefined;
        },
        after: async (saved, transactionTime) => {
          await db.expenseAttempts.update(key(shopId, actorId, attemptId), {
            state: 'QUEUED',
            queuedAt: transactionTime,
          });
          if (saved.operationId !== frozen.operationId)
            throw new ExpenseConfirmRefusedError('attempt_inconsistent');
        },
      },
    );
    return { operation, alreadyQueued };
  } catch (error) {
    if (error instanceof OfflineEnqueueDeniedError || isEligibilityRefusal(error))
      throw new ExpenseConfirmRefusedError('not_permitted');
    throw error;
  }
}

function isEligibilityRefusal(error: unknown): boolean {
  return (
    error instanceof TypeError &&
    /not eligible for (offline queueing|this account)/u.test(error.message)
  );
}
