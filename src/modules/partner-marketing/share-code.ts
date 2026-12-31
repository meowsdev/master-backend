import { randomBytes } from 'crypto';

/**
 * The code in `supeer.app/r/<code>`: short enough to be read out over the phone, long enough that nobody
 * finds somebody else's by guessing.
 *
 * No `0`, `O`, `1`, `l` or `I`, so a code written down by hand does not come back as a different one.
 */
const ALPHABET = '23456789abcdefghijkmnpqrstuvwxyz';

export const SHARE_CODE_LENGTH = 8;

export function newShareCode(): string {
  const bytes = randomBytes(SHARE_CODE_LENGTH);
  let code = '';
  for (const byte of bytes) code += ALPHABET[byte % ALPHABET.length];
  return code;
}
