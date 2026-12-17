import {
  Injectable,
  Logger,
  ServiceUnavailableException,
} from '@nestjs/common';
import {
  SslcommerzConfig,
  readSslcommerzConfig,
  sslcommerzCallbackUrls,
} from './sslcommerz.config';

/** What one started payment needs for the gateway's page. */
export interface InitiateInput {
  /** Our own id for this attempt (tran_id). */
  tranId: string;
  amount: number;
  productName: string;
  customerName: string;
  customerPhone: string;
  customerEmail?: string | null;
}

/** What the gateway's validation call says about one payment. */
export interface ValidationResult {
  /** VALID or VALIDATED means the money arrived; anything else does not. */
  status: string;
  tranId: string;
  amount: number;
  currency: string;
  /** What it was paid with, as the gateway names it (e.g. "BKASH-BKash", "VISA-Dutch Bangla"). */
  cardType: string | null;
  bankTranId: string | null;
}

const asNumber = (value: unknown) => {
  if (typeof value === 'number') return value;
  if (typeof value === 'string') return Number(value) || 0;
  return 0;
};
const asText = (value: unknown) =>
  typeof value === 'string' && value.trim() ? value.trim() : null;

/*
 * The SSLCommerz API, and nothing else: it starts a payment and it asks whether one really arrived. It keeps no
 * state and decides nothing — what the answers mean is OnlinePaymentService's business.
 *
 * Two calls (their v4 API):
 *  - gwprocess/v4/api.php: start a session; the answer carries the page to send the client to.
 *  - validator/api/validationserverAPI.php: ask about a payment by the val_id the gateway gave us. This is the
 *    only proof that money arrived — a browser coming back on the success address proves nothing.
 */
@Injectable()
export class SslcommerzClient {
  private readonly logger = new Logger(SslcommerzClient.name);

  /** The settings as they are now, or null when the store id and password are not set. */
  config(): SslcommerzConfig | null {
    return readSslcommerzConfig();
  }

  private settingsOrFail(): SslcommerzConfig {
    const config = this.config();
    if (!config)
      throw new ServiceUnavailableException(
        'Online payment is not switched on yet',
      );
    return config;
  }

  /** Starts a payment and gives back the address of the gateway's own page. */
  async initiate(input: InitiateInput): Promise<{ gatewayUrl: string }> {
    const config = this.settingsOrFail();
    const callbacks = sslcommerzCallbackUrls(config);
    const body = new URLSearchParams({
      store_id: config.storeId,
      store_passwd: config.storePassword,
      total_amount: input.amount.toFixed(2),
      currency: 'BDT',
      tran_id: input.tranId,
      // Where the gateway sends the browser back, and where it calls us server to server (sslcommerz.config.ts).
      success_url: callbacks.success,
      fail_url: callbacks.fail,
      cancel_url: callbacks.cancel,
      ipn_url: callbacks.ipn,
      shipping_method: 'NO',
      product_name: input.productName,
      product_category: 'Service',
      product_profile: 'general',
      cus_name: input.customerName,
      cus_phone: input.customerPhone,
      cus_email: input.customerEmail || 'no-reply@supeer.app',
      cus_add1: 'Bangladesh',
      cus_city: 'Dhaka',
      cus_country: 'Bangladesh',
    });

    const answer = await this.post(
      `${config.baseUrl}/gwprocess/v4/api.php`,
      body,
    );
    const gatewayUrl = asText(answer['GatewayPageURL']);
    if (!gatewayUrl) {
      this.logger.warn(
        `The gateway did not open a payment page: ${asText(answer['failedreason']) ?? 'no reason given'}`,
      );
      throw new ServiceUnavailableException(
        'The payment page could not be opened. Please try again in a little while.',
      );
    }
    return { gatewayUrl };
  }

  /** Asks the gateway whether this payment really arrived. */
  async validate(valId: string): Promise<ValidationResult> {
    const config = this.settingsOrFail();
    const url = new URL(
      `${config.baseUrl}/validator/api/validationserverAPI.php`,
    );
    url.searchParams.set('val_id', valId);
    url.searchParams.set('store_id', config.storeId);
    url.searchParams.set('store_passwd', config.storePassword);
    url.searchParams.set('format', 'json');

    const answer = await this.get(url.toString());
    return {
      status: asText(answer['status']) ?? 'UNKNOWN',
      tranId: asText(answer['tran_id']) ?? '',
      amount: asNumber(answer['amount']),
      currency: asText(answer['currency']) ?? '',
      cardType: asText(answer['card_type']),
      bankTranId: asText(answer['bank_tran_id']),
    };
  }

  private async post(
    url: string,
    body: URLSearchParams,
  ): Promise<Record<string, unknown>> {
    const response = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: body.toString(),
      signal: AbortSignal.timeout(20_000),
    }).catch((error: unknown) => {
      this.logger.warn(`The gateway could not be reached: ${String(error)}`);
      throw new ServiceUnavailableException(
        'The payment service could not be reached. Please try again in a little while.',
      );
    });
    return this.readJson(response);
  }

  private async get(url: string): Promise<Record<string, unknown>> {
    const response = await fetch(url, {
      signal: AbortSignal.timeout(20_000),
    }).catch((error: unknown) => {
      this.logger.warn(`The gateway could not be reached: ${String(error)}`);
      throw new ServiceUnavailableException(
        'The payment service could not be reached. Please try again in a little while.',
      );
    });
    return this.readJson(response);
  }

  private async readJson(response: Response): Promise<Record<string, unknown>> {
    const text = await response.text();
    try {
      const parsed: unknown = JSON.parse(text);
      return parsed && typeof parsed === 'object'
        ? (parsed as Record<string, unknown>)
        : {};
    } catch {
      this.logger.warn(
        `The gateway answered with something that is not JSON (${response.status})`,
      );
      return {};
    }
  }
}
