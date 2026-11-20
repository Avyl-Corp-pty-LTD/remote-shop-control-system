import { describe, expect, it } from 'vitest';
import { workerDestinationFor, workerDestinations } from './worker-navigation';

describe('Worker navigation model', () => {
  it('has one destination per path and Home first', () => {
    expect(workerDestinations[0]?.id).toBe('home');
    const paths = workerDestinations.map((destination) => destination.path);
    expect(new Set(paths).size).toBe(paths.length);
    for (const path of paths) expect(path.startsWith('/worker')).toBe(true);
  });

  it.each([
    ['/worker', 'home'],
    ['/worker/', 'home'],
    ['/worker/sale', 'sale'],
    ['/worker/past-sales', 'past-sales'],
    ['/worker/refunds', 'refunds'],
    ['/worker/customers', 'customers'],
    ['/worker/saved', 'saved'],
    ['/worker/saved/40000000-0000-4000-8000-000000000001', 'saved'],
    ['/worker/operations', 'operations'],
    ['/worker/stock', 'operations'],
    ['/worker/stock-count', 'operations'],
    ['/worker/cash-count', 'operations'],
    ['/worker/cash-deposits', 'operations'],
    ['/worker/receive', 'operations'],
    ['/worker/receive-orders', 'operations'],
    ['/worker/expense', 'operations'],
    ['/worker/register-customer', 'customers'],
    ['/worker/repayment', 'customers'],
    // A path that merely shares a prefix never borrows another destination.
    ['/worker/sales-unknown', 'home'],
    ['/worker/unknown', 'home'],
  ])('maps %s to %s', (path, id) => {
    expect(workerDestinationFor(path)).toBe(id);
  });
});
