export const RFC_UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu;

/** Validate an RFC UUID and return its one canonical local representation. */
export function canonicalizeUuid(value: string, field = 'identifier'): string {
  if (typeof value !== 'string' || !RFC_UUID_PATTERN.test(value))
    throw new TypeError(`${field} must be a valid UUID.`);
  return value.toLowerCase();
}

export function canonicalizeUuidList(values: readonly string[], field: string): string[] {
  return values.map((value, index) => canonicalizeUuid(value, `${field}[${index}]`));
}
