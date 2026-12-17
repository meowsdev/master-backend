/*
 * The gateway's own settings, read from the environment (docs/online-payment.md). Two values come from the
 * SSLCommerz panel: the store id and the store password. Without them the gateway is simply off, and the app
 * keeps taking money the way it always has (a bKash send money the office checks).
 *
 * Two addresses matter as much as the credentials, and they are not the same thing:
 *  - where the gateway calls US back (this API). It must be this backend, not the website: the website has no
 *    such route and answers 404.
 *  - where the client's browser is sent afterwards (the website).
 * Each can be given on its own (SSLCZ_CALLBACK_URL / SSLCZ_RETURN_URL) for the case where the general settings
 * cannot say it: FRONTEND_ORIGINS may be a list, or "*", which is no address at all.
 *
 * The website's address is never guessed. Nothing here knows which port or domain the site is served on, and a
 * guess would send a paying client to a page that does not exist. Without it online payment simply stays off, and
 * the log says which value to set.
 */

export interface SslcommerzConfig {
  storeId: string;
  storePassword: string;
  /** false: the sandbox, where test cards and test wallets work and no real money moves. */
  isLive: boolean;
  /** Where the gateway's own pages and APIs live, sandbox or live. */
  baseUrl: string;
  /** Public address of THIS API: the gateway calls it back, so it cannot be localhost in production. */
  apiUrl: string;
  /** The website the client's browser is sent back to. */
  appUrl: string;
}

const LIVE_BASE = 'https://securepay.sslcommerz.com';
const SANDBOX_BASE = 'https://sandbox.sslcommerz.com';

/** The first real web address in a value, or null: a list, an empty value and "*" all have none. */
function firstUrl(value: string | undefined): string | null {
  for (const part of (value ?? '').split(',')) {
    const candidate = part.trim().replace(/\/+$/, '');
    if (!candidate || candidate === '*') continue;
    try {
      const url = new URL(candidate);
      if (url.protocol === 'http:' || url.protocol === 'https:')
        return candidate;
    } catch {
      // Not an address: look at the next one.
    }
  }
  return null;
}

/** The website the client is sent back to, as the settings give it; null when they do not. */
const returnUrl = () =>
  firstUrl(process.env.SSLCZ_RETURN_URL) ??
  firstUrl(process.env.FRONTEND_ORIGINS);

/**
 * The settings, or null when the gateway cannot be used: the store id and password are not both set, or there is
 * no website address to send the client back to.
 */
export function readSslcommerzConfig(): SslcommerzConfig | null {
  const storeId = process.env.SSLCZ_STORE_ID?.trim();
  const storePassword = process.env.SSLCZ_STORE_PASSWD?.trim();
  const appUrl = returnUrl();
  if (!storeId || !storePassword || !appUrl) return null;
  const isLive = process.env.SSLCZ_IS_LIVE === 'true';
  return {
    storeId,
    storePassword,
    isLive,
    baseUrl: isLive ? LIVE_BASE : SANDBOX_BASE,
    // This server's own address: the port it really listens on, never a guessed one.
    apiUrl:
      firstUrl(process.env.SSLCZ_CALLBACK_URL) ??
      firstUrl(process.env.PUBLIC_API_URL) ??
      `http://localhost:${process.env.PORT || '4500'}`,
    appUrl,
  };
}

/**
 * The four addresses the gateway is given, built in one place so what is sent can be read (and printed) without
 * reading the request that sends it:
 *  - success / fail / cancel: where the client's BROWSER is sent back, through this API, which then puts them in
 *    the order's chat on the website.
 *  - ipn: the gateway's own server-to-server call, which is what really confirms the money.
 * All four belong to this backend (apiUrl), never to the website.
 */
export function sslcommerzCallbackUrls(config: SslcommerzConfig) {
  const base = `${config.apiUrl}/api/v1/payment-gateway`;
  return {
    success: `${base}/return/success`,
    fail: `${base}/return/fail`,
    cancel: `${base}/return/cancel`,
    ipn: `${base}/ipn`,
  };
}

/** Set up by halves: what is missing, in plain words. Null when nothing is set up, or everything is. */
export function sslcommerzSetupProblem(): string | null {
  const hasKeys = Boolean(
    process.env.SSLCZ_STORE_ID?.trim() &&
    process.env.SSLCZ_STORE_PASSWD?.trim(),
  );
  if (!hasKeys || returnUrl()) return null;
  return 'SSLCZ: the store id and password are set, but there is no website address to send the client back to, so online payment stays off. Set SSLCZ_RETURN_URL to the address the site is served on (e.g. http://localhost:3001), or put a real address in FRONTEND_ORIGINS.';
}

/** What is wrong with the two addresses, in plain words; empty when they are both usable. */
export function sslcommerzAddressWarnings(config: SslcommerzConfig): string[] {
  const warnings: string[] = [];
  const api = new URL(config.apiUrl);
  const app = new URL(config.appUrl);
  if (api.origin === app.origin)
    warnings.push(
      `SSLCZ: the gateway is told to call back ${config.apiUrl}, which is the website itself. It must be this API (SSLCZ_CALLBACK_URL or PUBLIC_API_URL), or every return answers 404.`,
    );
  if (
    config.isLive &&
    (api.hostname === 'localhost' || api.hostname === '127.0.0.1')
  )
    warnings.push(
      'SSLCZ: live mode with a localhost callback. The gateway cannot reach this machine, so no payment will ever be confirmed.',
    );
  return warnings;
}
