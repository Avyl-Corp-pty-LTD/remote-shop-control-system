// Tablet reference (design §11.6, DQ-1 [APPROVED format]). A deterministic human locator only:
// never authentication, authorisation, an idempotency key or a unique identifier, and never placed
// in a URL. It is derived on demand from the original envelope's deviceId and localSequence.

/** Server regex for `deviceRecoveryCode` (13.3d `…20261102130000…:219`). */
export const RECOVERY_CODE_PATTERN = /^[A-Z0-9]{4,12}(-[A-Z0-9]{4,12}){1,3}$/u;

export function deriveTabletReference(deviceId: string, localSequence: number): string {
  if (!Number.isSafeInteger(localSequence) || localSequence < 1)
    throw new RangeError('A tablet reference needs a positive device sequence.');
  const hex = deviceId.replaceAll('-', '');
  if (!/^[0-9a-fA-F]{6}/u.test(hex)) throw new TypeError('A tablet reference needs a device id.');
  const hex6 = hex.slice(0, 6).toUpperCase();
  const seq = String(localSequence).padStart(6, '0');
  return seq.length <= 12
    ? `${hex6}-${seq}`
    : `${hex6}-${seq.slice(0, seq.length - 12).padStart(4, '0')}-${seq.slice(-12)}`;
}

/**
 * Input normalisation for "Find by tablet reference": trim, uppercase, remove spaces, convert en/em
 * dashes, insert a hyphen after six characters when none is present (12+ characters), validate.
 */
export function normaliseTabletReferenceInput(input: string): string | null {
  let value = input.trim().toUpperCase().replaceAll(/\s+/gu, '').replaceAll(/[–—]/gu, '-');
  if (!value.includes('-') && value.length >= 12) value = `${value.slice(0, 6)}-${value.slice(6)}`;
  return RECOVERY_CODE_PATTERN.test(value) ? value : null;
}

export const TABLET_REFERENCE_FORMAT_HELP =
  'Enter the reference as shown on the tablet, for example 7F3A91-000042.';

/** Screen-reader label that spells the reference character by character. */
export function tabletReferenceSpokenLabel(reference: string): string {
  return `Tablet reference ${reference
    .split('')
    .map((character) => (character === '-' ? 'dash' : character))
    .join(' ')}`;
}
