import {
  ClipboardList,
  CloudUpload,
  House,
  ReceiptText,
  RotateCcw,
  ShoppingCart,
  UsersRound,
  type LucideIcon,
} from 'lucide-react';

/**
 * The approved Worker information architecture (one LUNA brand, Worker-specific destinations).
 * Each destination owns the focused workflow routes that sit underneath it, so the sidebar shows
 * the Worker where they are without moving any existing route or deep link.
 */
export interface WorkerDestination {
  readonly id: 'home' | 'sale' | 'past-sales' | 'operations' | 'customers' | 'refunds' | 'saved';
  readonly label: string;
  readonly path: string;
  readonly icon: LucideIcon;
  /** Other existing Worker routes that belong to this destination. */
  readonly owns: readonly string[];
}

export const workerDestinations: readonly WorkerDestination[] = [
  { id: 'home', label: 'Home', path: '/worker', icon: House, owns: [] },
  { id: 'sale', label: 'New Sale', path: '/worker/sale', icon: ShoppingCart, owns: [] },
  {
    id: 'past-sales',
    label: 'Past Sales',
    path: '/worker/past-sales',
    icon: ReceiptText,
    owns: [],
  },
  {
    id: 'operations',
    label: 'Operations',
    path: '/worker/operations',
    icon: ClipboardList,
    owns: [
      '/worker/stock',
      '/worker/stock-count',
      '/worker/cash-count',
      '/worker/cash-deposits',
      '/worker/receive',
      '/worker/receive-orders',
      '/worker/expense',
    ],
  },
  {
    id: 'customers',
    label: 'Customers & Credit',
    path: '/worker/customers',
    icon: UsersRound,
    owns: ['/worker/register-customer', '/worker/repayment'],
  },
  { id: 'refunds', label: 'Refunds', path: '/worker/refunds', icon: RotateCcw, owns: [] },
  {
    id: 'saved',
    label: 'Saved work & sync',
    path: '/worker/saved',
    icon: CloudUpload,
    owns: [],
  },
];

function normalise(pathname: string): string {
  const trimmed = pathname.replace(/\/+$/u, '');
  return trimmed === '' ? '/' : trimmed;
}

/** Exactly one destination is current for any Worker path; unknown paths fall back to Home. */
export function workerDestinationFor(pathname: string): WorkerDestination['id'] {
  const path = normalise(pathname);
  for (const destination of workerDestinations) {
    if (destination.id === 'home') continue;
    const roots = [destination.path, ...destination.owns];
    if (roots.some((root) => path === root || path.startsWith(`${root}/`))) return destination.id;
  }
  return 'home';
}
