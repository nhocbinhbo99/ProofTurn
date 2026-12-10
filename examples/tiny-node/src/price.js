/** Price in cents after a percentage discount, rounded half up. */
export function applyDiscount(cents, percent) {
  if (!Number.isInteger(cents) || cents < 0) throw new RangeError('cents must be a non-negative integer');
  if (typeof percent !== 'number' || percent < 0 || percent > 100) throw new RangeError('percent must be 0..100');
  return Math.round((cents * (100 - percent)) / 100);
}
