import { Injectable } from '@nestjs/common';
import {
  HttpClient,
  HttpResponseError,
  InjectHttpClient,
  toHttpException,
} from '@nestjs/http-client';

/** What we use of the provider's payment. */
type ProviderPayment = { id: string; checkoutUrl: string };

/** The only code that calls the payment provider. */
@Injectable()
export class ProviderClient {
  constructor(
    @InjectHttpClient('payments') private readonly http: HttpClient,
  ) {}

  /** Asked again for the same order, the provider returns the same payment. */
  async createPayment(order: {
    id: number;
    totalPaise: number;
  }): Promise<ProviderPayment> {
    try {
      const { data } = await this.http.post<ProviderPayment>('/v1/payments', {
        json: {
          amount: order.totalPaise,
          currency: 'INR',
          reference: String(order.id),
        },
        headers: { 'idempotency-key': `order-${order.id}` },
        // Repeating a POST could charge twice. The key makes it safe.
        retry: { methods: ['POST'] },
      });
      return data;
    } catch (error) {
      // 502 when the provider fails, 504 when it doesn't answer in time.
      throw toHttpException(error);
    }
  }

  /**
   * Gives the whole payment back. Asked again for the same payment, the
   * provider refunds nothing more. One try: the outbox repeats it later.
   * Also fine when the money already went back, for example by hand.
   */
  async refund(
    providerPaymentId: string,
    paymentId: number,
    signal: AbortSignal,
  ): Promise<void> {
    try {
      await this.http.post('/v1/refunds', {
        json: { paymentId: providerPaymentId },
        headers: { 'idempotency-key': `refund-${paymentId}` },
        retry: false,
        signal,
      });
    } catch (error) {
      if (!isAlreadyRefunded(error)) throw error;
    }
  }
}

function isAlreadyRefunded(error: unknown): boolean {
  if (!(error instanceof HttpResponseError)) return false;
  const body = error.body as { code?: unknown } | null | undefined;
  return body?.code === 'already_refunded';
}
