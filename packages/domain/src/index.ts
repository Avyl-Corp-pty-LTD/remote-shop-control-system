/** Small pure helper proving the domain package has no application dependencies. */
export function isNonEmptyText(value: string): boolean {
  return value.trim().length > 0;
}
