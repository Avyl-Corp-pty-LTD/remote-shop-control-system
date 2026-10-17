// Thirteen or more ASCII digits joined only by single ordinary separators
// (space, no-break space, hyphen/dash, period, slash, underscore). Mirrors
// private.contains_id_like_digits on the server.
const ID_LIKE_DIGIT_SEQUENCE = /\d(?:[ \u00a0._/\u2010-\u2014-]?\d){12}/u;

/** Defense-in-depth guard against ID-like digit sequences in safe text. */
export function containsIdLikeDigitSequence(value: string): boolean {
  return ID_LIKE_DIGIT_SEQUENCE.test(value);
}
