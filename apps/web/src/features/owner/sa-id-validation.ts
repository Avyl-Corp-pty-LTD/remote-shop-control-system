export type SaIdValidationResult =
  | { readonly valid: true; readonly normalized: string }
  | {
      readonly valid: false;
      readonly code: 'format' | 'date' | 'citizenship' | 'checksum';
      readonly message: string;
    };

function validNonFutureDate(year: number, month: number, day: number, today: Date): boolean {
  const date = new Date(Date.UTC(year, month - 1, day));
  if (
    date.getUTCFullYear() !== year ||
    date.getUTCMonth() !== month - 1 ||
    date.getUTCDate() !== day
  ) {
    return false;
  }
  const currentDate = Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), today.getUTCDate());
  return date.getTime() <= currentDate;
}

/** Mirrors private.normalize_sa_id without retaining or logging the supplied identity. */
export function validateSouthAfricanId(value: string, today = new Date()): SaIdValidationResult {
  const normalized = value.replace(/^ +| +$/gu, '');
  if (!/^\d{13}$/u.test(normalized)) {
    return {
      valid: false,
      code: 'format',
      message: 'Enter all 13 digits from the South African ID.',
    };
  }

  const yearSuffix = Number(normalized.slice(0, 2));
  const month = Number(normalized.slice(2, 4));
  const day = Number(normalized.slice(4, 6));
  const year2000 = 2000 + yearSuffix;
  const dateValid =
    validNonFutureDate(year2000, month, day, today) ||
    validNonFutureDate(1900 + yearSuffix, month, day, today);
  if (!dateValid) {
    return {
      valid: false,
      code: 'date',
      message: 'The date in this ID is not a valid past date. Check the ID number.',
    };
  }

  if (normalized[10] !== '0' && normalized[10] !== '1') {
    return {
      valid: false,
      code: 'citizenship',
      message: 'Check the citizenship digit in the ID number.',
    };
  }

  let sum = 0;
  for (let index = 0; index < 12; index += 1) {
    let digit = Number(normalized[index]);
    if (index % 2 === 1) {
      digit *= 2;
      if (digit > 9) digit -= 9;
    }
    sum += digit;
  }
  if ((10 - (sum % 10)) % 10 !== Number(normalized[12])) {
    return {
      valid: false,
      code: 'checksum',
      message: 'Check the ID number; its check digit does not match.',
    };
  }

  return { valid: true, normalized };
}
