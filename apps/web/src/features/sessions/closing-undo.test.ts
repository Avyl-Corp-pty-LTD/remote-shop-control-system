import { describe, expect, it, vi } from 'vitest';
import {
  closingUndoRefusalText,
  hasUnconfirmedLocalCount,
  readClosingStatus,
  undoClosing,
} from './closing-undo';

const SESSION = '30000000-0000-4000-8000-000000000001';
const client = (rpc: (...args: unknown[]) => unknown) => ({ rpc }) as never;
const ok = (data: unknown) => vi.fn(async () => ({ data, error: null }));
const fail = (message: string) => vi.fn(async () => ({ data: null, error: { message } }));

describe('Undo closing client', () => {
  it('confirms success only from a well-formed server answer', async () => {
    const rpc = ok({
      contractVersion: 1,
      result: 'undone',
      sessionId: SESSION,
      state: 'active',
      closingAttemptSeq: 3,
    });
    expect(await undoClosing(client(rpc), SESSION, 3)).toEqual({ kind: 'undone', replayed: false });
    expect(rpc).toHaveBeenCalledWith('worker_undo_closing_v1', {
      p_session_id: SESSION,
      p_expected_closing_attempt_seq: 3,
    });
  });

  it('reports an exact replay as the same success', async () => {
    const rpc = ok({
      contractVersion: 1,
      result: 'replayed',
      sessionId: SESSION,
      state: 'active',
      closingAttemptSeq: 3,
    });
    expect(await undoClosing(client(rpc), SESSION, 3)).toEqual({ kind: 'undone', replayed: true });
  });

  it.each([
    'closing_has_stock_count',
    'closing_has_cash_count',
    'closing_has_custody',
    'closing_has_unresolved_operations',
    'closing_completed',
    'attempt_stale',
    'illegal_transition',
    'not_authorized',
  ])('maps the server refusal %s to a refusal, never a success', async (code) => {
    expect(await undoClosing(client(fail(code)), SESSION, 3)).toEqual({ kind: 'refused', code });
    expect(closingUndoRefusalText(code)).not.toBe(closingUndoRefusalText('unknown_code'));
  });

  it('treats a network failure, a gateway error or a malformed answer as uncertain, never success', async () => {
    expect(
      await undoClosing(client(vi.fn(async () => Promise.reject(new Error('net')))), SESSION, 3),
    ).toEqual({
      kind: 'uncertain',
    });
    expect(await undoClosing(client(fail('Failed to fetch')), SESSION, 3)).toEqual({
      kind: 'uncertain',
    });
    expect(await undoClosing(client(ok({ result: 'undone' })), SESSION, 3)).toEqual({
      kind: 'uncertain',
    });
    expect(
      await undoClosing(
        client(
          ok({
            contractVersion: 1,
            result: 'undone',
            sessionId: SESSION,
            state: 'closing',
            closingAttemptSeq: 3,
          }),
        ),
        SESSION,
        3,
      ),
    ).toEqual({ kind: 'uncertain' });
  });

  it('reads the closing status strictly', async () => {
    const good = {
      contractVersion: 1,
      sessionId: SESSION,
      state: 'closing',
      closingAttemptSeq: 2,
      canUndo: true,
      refusalCode: null,
    };
    expect(await readClosingStatus(client(ok(good)), SESSION)).toEqual(good);
    await expect(readClosingStatus(client(ok({ ...good, extra: 1 })), SESSION)).rejects.toThrow();
    await expect(readClosingStatus(client(fail('x')), SESSION)).rejects.toBeTruthy();
  });

  it('knows a count this tablet has not had confirmed', async () => {
    const rows = (state: string, operationType: string, shopSessionId = SESSION) => [
      { shopId: 's', actorId: 'a', shopSessionId, operationType, state },
    ];
    const db = (list: unknown[]) =>
      ({
        inventoryOperationAttempts: {
          filter: (predicate: (row: never) => boolean) => ({
            toArray: async () => list.filter((row) => predicate(row as never)),
          }),
        },
      }) as never;
    expect(
      await hasUnconfirmedLocalCount(db(rows('PREPARED', 'cash.count')), 's', 'a', SESSION),
    ).toBe(true);
    expect(
      await hasUnconfirmedLocalCount(
        db(rows('SUBMITTED', 'stock.count_submit')),
        's',
        'a',
        SESSION,
      ),
    ).toBe(true);
    expect(
      await hasUnconfirmedLocalCount(db(rows('ACCEPTED', 'cash.count')), 's', 'a', SESSION),
    ).toBe(false);
    expect(
      await hasUnconfirmedLocalCount(
        db(rows('PREPARED', 'bank_deposit.record')),
        's',
        'a',
        SESSION,
      ),
    ).toBe(false);
    expect(
      await hasUnconfirmedLocalCount(
        db(rows('PREPARED', 'cash.count', 'other')),
        's',
        'a',
        SESSION,
      ),
    ).toBe(false);
  });
});
