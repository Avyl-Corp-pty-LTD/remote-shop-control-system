import { describe, expect, it } from 'vitest';
import { validateSouthAfricanId } from './sa-id-validation';

const today = new Date('2026-10-28T12:00:00.000Z');

describe('South African ID validation', () => {
  it('accepts the canonical synthetic registration fixture', () => {
    expect(validateSouthAfricanId('8001015009087', today)).toEqual({
      valid: true,
      normalized: '8001015009087',
    });
  });

  it('rejects malformed length before registration review', () => {
    expect(validateSouthAfricanId('000000000000', today)).toMatchObject({
      valid: false,
      code: 'format',
    });
  });

  it('rejects impossible dates, unsupported citizenship digits, and invalid check digits', () => {
    expect(validateSouthAfricanId('8013325009087', today)).toMatchObject({
      valid: false,
      code: 'date',
    });
    expect(validateSouthAfricanId('8001015209281', today)).toMatchObject({
      valid: false,
      code: 'citizenship',
    });
    expect(validateSouthAfricanId('8001015009088', today)).toMatchObject({
      valid: false,
      code: 'checksum',
    });
  });

  it('matches the canonical non-future century fallback rule', () => {
    expect(validateSouthAfricanId('2701015009088', today)).toMatchObject({
      valid: true,
      normalized: '2701015009088',
    });
  });
});
