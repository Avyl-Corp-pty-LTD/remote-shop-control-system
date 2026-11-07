import {
  Activity,
  BookOpen,
  ChartBarBig,
  ChartColumn,
  CreditCard,
  FileChartColumnIncreasing,
  House,
  Landmark,
  LayoutDashboard,
  PackageCheck,
  RotateCcw,
  Scale,
  ShoppingCart,
  TrendingUp,
  TriangleAlert,
  UsersRound,
  Wallet,
  type LucideIcon,
} from 'lucide-react';

export interface OwnerDestination {
  readonly label: string;
  readonly path: string;
  readonly icon: LucideIcon;
  readonly keywords: readonly string[];
}

/** Every authorised Owner route, in the LUNA sidebar order. */
export const ownerDestinations: readonly OwnerDestination[] = [
  { label: 'Home', path: '/owner', icon: House, keywords: ['dashboard', 'overview'] },
  {
    label: 'Attention',
    path: '/owner/attention',
    icon: TriangleAlert,
    keywords: ['alerts', 'notifications', 'review', 'refunds', 'recovery', 'decisions'],
  },
  {
    label: 'Sales',
    path: '/owner/sales',
    icon: ShoppingCart,
    keywords: ['transactions', 'gross', 'payment mix', 'average per sale'],
  },
  {
    label: 'Refunds',
    path: '/owner/refunds',
    icon: RotateCcw,
    keywords: ['returns', 'refund eligibility', 'authorize refund', 'refund status'],
  },
  {
    label: 'Activity',
    path: '/owner/activity',
    icon: FileChartColumnIncreasing,
    keywords: ['events', 'history', 'log', 'audit'],
  },
  {
    label: 'Cash',
    path: '/owner/cash',
    icon: Wallet,
    keywords: ['expected', 'cash count', 'variance', 'difference', 'expenses'],
  },
  {
    label: 'Stock',
    path: '/owner/stock',
    icon: PackageCheck,
    keywords: ['inventory', 'low stock', 'out of stock', 'stock count', 'reconciliation'],
  },
  {
    label: 'Customers',
    path: '/owner/customers',
    icon: UsersRound,
    keywords: ['register customer', 'credit access', 'people'],
  },
  {
    label: 'Credit',
    path: '/owner/credit',
    icon: CreditCard,
    keywords: ['outstanding', 'overdue', 'repayments', 'banned'],
  },
  {
    label: 'Financials',
    path: '/owner/financial-performance',
    icon: Landmark,
    keywords: [
      'financial performance',
      'profit',
      'gross profit',
      'cost of goods sold',
      'cogs',
      'operating expenses',
      'digital transactions',
      'refunds',
      'credit repayments',
      'compare periods',
      'trend',
    ],
  },
  {
    label: 'Analytics',
    path: '/owner/analytics',
    icon: ChartBarBig,
    keywords: ['sales trend', 'products', 'payment mix', 'inventory movement', 'comparison'],
  },
  {
    label: 'Reports',
    path: '/owner/reports',
    icon: ChartColumn,
    keywords: ['sales report', 'summary', 'performance'],
  },
  {
    label: 'Financial Position',
    path: '/owner/financial-position',
    icon: Scale,
    keywords: ['position', 'as of', 'cash custody', 'receivables', 'carrying value', 'obligations'],
  },
  {
    label: 'Catalogue',
    path: '/owner/catalogue',
    icon: BookOpen,
    keywords: ['products', 'prices', 'items'],
  },
];

export type OwnerDashboardViewId = 'overview' | 'analytics' | 'operations' | 'performance';

export interface OwnerDashboardView {
  readonly id: OwnerDashboardViewId;
  readonly label: string;
  readonly path: string;
  readonly icon: LucideIcon;
  /** What the view is for; future views state it instead of showing data. */
  readonly purpose: string;
}

/**
 * The Home header tabs route to the canonical screens for completed functionality. The legacy
 * `?view=` URLs are redirected by OwnerHomePage so bookmarks cannot reach obsolete placeholders.
 */
export const ownerDashboardViews: readonly OwnerDashboardView[] = [
  {
    id: 'overview',
    label: 'Overview',
    path: '/owner',
    icon: LayoutDashboard,
    purpose: 'The shop at a glance.',
  },
  {
    id: 'analytics',
    label: 'Analytics',
    path: '/owner/analytics',
    icon: ChartBarBig,
    purpose: 'Exploring shop data across trading sessions.',
  },
  {
    id: 'operations',
    label: 'Operations',
    path: '/owner?view=operations',
    icon: Activity,
    purpose: 'Monitoring day-to-day shop operations.',
  },
  {
    id: 'performance',
    label: 'Performance',
    path: '/owner/financial-performance',
    icon: TrendingUp,
    purpose: 'Evaluating shop performance over time.',
  },
];

/** The view a `/owner` URL addresses; a missing or unknown `view` is Overview. */
export function ownerDashboardViewFor(search: URLSearchParams): OwnerDashboardView {
  const id = search.get('view');
  return ownerDashboardViews.find((view) => view.id === id) ?? ownerDashboardViews[0]!;
}

export interface OwnerSearchEntry {
  readonly label: string;
  readonly path: string;
  readonly kind: 'Page' | 'Home section' | 'Sales view';
  readonly keywords: readonly string[];
}

/**
 * The initial LUNA search scope: Owner pages, Home dashboard sections and addressable Sales
 * windows. It navigates to where shop data lives; it does not search records.
 */
export const ownerSearchEntries: readonly OwnerSearchEntry[] = [
  ...ownerDestinations.map(({ label, path, keywords }) => ({
    label,
    path,
    keywords,
    kind: 'Page' as const,
  })),
  {
    label: 'Shop pulse',
    path: '/owner#owner-overview',
    kind: 'Home section',
    keywords: ['session', 'business day', 'trading', 'open', 'closed', 'freshness', 'quality'],
  },
  {
    label: 'Sales Data',
    path: '/owner#owner-sales',
    kind: 'Home section',
    keywords: ['today', 'gross sales', 'trend', 'last 7 trading sessions'],
  },
  {
    label: 'Cash summary',
    path: '/owner#owner-cash',
    kind: 'Home section',
    keywords: ['expected amount', 'count state', 'difference', 'review state'],
  },
  {
    label: 'Stock summary',
    path: '/owner#owner-stock',
    kind: 'Home section',
    keywords: ['low stock', 'out of stock', 'not initialised', 'pending decisions'],
  },
  {
    label: 'Attention preview',
    path: '/owner#owner-attention-preview',
    kind: 'Home section',
    keywords: ['items need action', 'refunds needing action'],
  },
  {
    label: 'Credit summary',
    path: '/owner#owner-credit',
    kind: 'Home section',
    keywords: ['outstanding', 'overdue', 'banned customers'],
  },
  {
    label: 'Decisions and closing support',
    path: '/owner#owner-decisions',
    kind: 'Home section',
    keywords: ['open shop session', 'start trading', 'resume', 'close', 'missing evidence'],
  },
  {
    label: 'System status',
    path: '/owner#system',
    kind: 'Home section',
    keywords: ['tablet', 'device', 'sync', 'app version', 'check-in'],
  },
  {
    label: 'Performance',
    path: '/owner#owner-performance',
    kind: 'Home section',
    keywords: ['last 7 trading sessions', 'transactions', 'average per sale'],
  },
  {
    label: 'Recent activity',
    path: '/owner#owner-activity',
    kind: 'Home section',
    keywords: ['latest events', 'history'],
  },
  {
    label: "Today's Sales",
    path: '/owner/sales?window=TODAY',
    kind: 'Sales view',
    keywords: ['today'],
  },
  {
    label: 'Sales — last 7 trading sessions',
    path: '/owner/sales?window=7',
    kind: 'Sales view',
    keywords: ['week', 'seven'],
  },
  {
    label: 'Sales — last 30 trading sessions',
    path: '/owner/sales?window=30',
    kind: 'Sales view',
    keywords: ['month', 'thirty'],
  },
];

function normalise(value: string) {
  return value.toLocaleLowerCase('en-ZA').replace(/\s+/gu, ' ').trim();
}

/** Ranked matches: every query word must appear in the label or keywords. */
export function searchOwnerEntries(query: string, limit = 8): OwnerSearchEntry[] {
  const words = normalise(query).split(' ').filter(Boolean);
  if (words.length === 0) return [];
  const phrase = words.join(' ');
  return ownerSearchEntries
    .map((entry, index) => {
      const label = normalise(entry.label);
      const haystack = [label, ...entry.keywords.map(normalise)].join(' | ');
      if (!words.every((word) => haystack.includes(word))) return null;
      const rank = label.startsWith(phrase) ? 0 : label.includes(phrase) ? 1 : 2;
      return { entry, rank, index };
    })
    .filter((match) => match !== null)
    .sort((a, b) => a.rank - b.rank || a.index - b.index)
    .slice(0, limit)
    .map(({ entry }) => entry);
}
