import { Injectable, Logger } from '@nestjs/common';
import { createHmac } from 'node:crypto';
import { safeEqual } from '../../common/crypto';
import { AppError } from '../../common/errors';
import { env } from '../../config/env';

export interface IntentionInput {
  amountMinor: number;
  currency: string;
  reference: string;
  itemName: string;
  customer: { firstName: string; lastName: string; email: string; phone: string };
}

/** Field order is defined by Paymob; the values are concatenated without a separator. */
const TRANSACTION_FIELDS = [
  'amount_cents', 'created_at', 'currency', 'error_occured', 'has_parent_transaction', 'id', 'integration_id', 'is_3d_secure',
  'is_auth', 'is_capture', 'is_refunded', 'is_standalone_payment', 'is_voided', 'order.id', 'owner', 'pending',
  'source_data.pan', 'source_data.sub_type', 'source_data.type', 'success',
];
const TOKEN_FIELDS = ['card_subtype', 'created_at', 'email', 'id', 'masked_pan', 'merchant_id', 'order_id', 'token'];

const pick = (obj: unknown, path: string): unknown =>
  path.split('.').reduce<unknown>((o, k) => (o && typeof o === 'object' ? (o as Record<string, unknown>)[k] : undefined), obj);

@Injectable()
export class PaymobClient {
  private readonly log = new Logger('Paymob');

  get enabled() {
    return env.paymob !== null;
  }

  private config() {
    if (!env.paymob) throw new AppError(503, 'PAYMENTS_UNAVAILABLE', 'Online payments are not configured');
    return env.paymob;
  }

  verify(kind: 'TRANSACTION' | 'TOKEN', obj: unknown, hmac: string): boolean {
    const { hmacSecret } = this.config();
    const data = (kind === 'TRANSACTION' ? TRANSACTION_FIELDS : TOKEN_FIELDS).map((f) => String(pick(obj, f) ?? '')).join('');
    return safeEqual(createHmac('sha512', hmacSecret).update(data).digest('hex'), hmac.toLowerCase());
  }

  integrationAllowed(id: unknown) {
    return this.config().integrationIds.includes(Number(id));
  }

  async createIntention(input: IntentionInput) {
    const c = this.config();
    const { customer } = input;
    let body: { client_secret?: string; intention_order_id?: number | string };
    try {
      const res = await fetch(`${c.baseUrl}/v1/intention/`, {
        method: 'POST',
        headers: { Authorization: `Token ${c.secretKey}`, 'Content-Type': 'application/json' },
        signal: AbortSignal.timeout(15_000),
        body: JSON.stringify({
          amount: input.amountMinor,
          currency: input.currency,
          payment_methods: c.integrationIds,
          items: [{ name: input.itemName, amount: input.amountMinor, description: input.itemName, quantity: 1 }],
          billing_data: { first_name: customer.firstName, last_name: customer.lastName, email: customer.email, phone_number: customer.phone },
          special_reference: input.reference,
          notification_url: `${env.publicUrl}/api/v1/billing/webhooks/paymob`,
          redirection_url: `${env.webUrl}/billing/result`,
        }),
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      body = (await res.json()) as typeof body;
      if (!body.client_secret || !body.intention_order_id) throw new Error('Incomplete response');
    } catch (e) {
      this.log.error(`Create intention failed: ${(e as Error).message}`);
      throw new AppError(502, 'PAYMENT_PROVIDER_ERROR', 'The payment provider could not start the checkout, try again');
    }
    const query = new URLSearchParams({ publicKey: c.publicKey, clientSecret: body.client_secret });
    return { orderId: String(body.intention_order_id), checkoutUrl: `${c.baseUrl}/unifiedcheckout/?${query}` };
  }
}
