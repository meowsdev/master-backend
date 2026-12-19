/**
 * The words of every SMS the app sends, in one place. Keep them in plain English (GSM-7) so each stays one cheap SMS:
 * no Bangla, emoji, curly quotes, em dashes or ৳ (any of these makes it Unicode: 70 characters a part).
 */

/** "3 minutes", "1 minute", "90 seconds": the real expiry, so the SMS never promises a different time than the server keeps. */
export function formatDuration(seconds: number): string {
  if (seconds % 60 === 0) {
    const minutes = seconds / 60;
    return `${minutes} minute${minutes === 1 ? '' : 's'}`;
  }
  return `${seconds} seconds`;
}

/**
 * The login / verification OTP (owner's choice, 2026-12-05). One GSM SMS: about 90 characters with a short brand
 * name; SmsService refuses an OTP that would need two parts, and the boot check warns when the brand name is too long.
 */
export const otpSms = (
  brandName: string,
  code: string,
  expiresInSeconds: number,
) =>
  `Your ${brandName} OTP is ${code}. It expires in ${formatDuration(expiresInSeconds)}. Do not share this code with anyone.`;

/**
 * An order was created for somebody the app cannot reach: a number nobody has signed in with, or a client who
 * logged out (owner, 2026-12-19; re-engagement/app-reach.ts). Plain English with no currency sign, so it stays one
 * cheap SMS; the amount is left out on purpose, since the person may not be the one holding the phone's screen.
 */
export const orderCreatedSms = (
  brandName: string,
  referenceCode: string,
  webUrl: string,
) =>
  `${brandName}: an order (#${referenceCode}) has been created for you. Check it here: ${webUrl}`;
