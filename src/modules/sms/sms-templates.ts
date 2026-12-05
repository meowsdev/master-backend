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
