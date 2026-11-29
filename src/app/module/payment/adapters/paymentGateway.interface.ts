import {
  PaymentGateway,
  PaymentMethod,
} from "../../../../generated/prisma/enums";
import { TGatewayStatus } from "../payment.utils";

/*
 * One adapter per gateway (core rule: adapter pattern). The payment
 * service only talks to this interface, never to a gateway API directly.
 * Adding a gateway = a new adapter + an entry in adapters/index.ts.
 */

export interface ICheckoutInput {
  payment: {
    id: string;
    transactionId: string;
    // "499.00"
    amount: string;
    currency: string;
  };
  invoice: { id: string; invoiceNumber: string; description: string };
  customer: { name: string; email: string | null; phone: string | null };
  method: PaymentMethod;
  // BACKEND_URL/api/v1/payments/callback/<gateway>
  callbackUrl: string;
  // BACKEND_URL/api/v1/payments/webhooks/<gateway>
  webhookUrl: string;
}

export interface ICheckoutResult {
  // the gateway's checkout id (bKash paymentID, SSLCommerz sessionkey)
  gatewayReference: string;
  // where the customer is sent to pay
  checkoutUrl: string;
  raw: unknown;
}

// what came back on the customer's redirect (or inside a webhook)
export interface ICallbackData {
  gatewayReference: string | null;
  transactionId: string | null;
  outcome: "success" | "failure" | "cancel" | "unknown";
  // gateway-specific extras, e.g. SSLCommerz val_id
  extra?: Record<string, string>;
}

export interface IVerifyInput {
  gatewayReference: string | null;
  transactionId: string;
  callback?: ICallbackData;
}

// the gateway's answer, asked server-to-server (callback params are never trusted)
export interface IVerifyResult {
  status: TGatewayStatus;
  // amount the gateway charged, as a string ("499.00"); null if unknown
  amount: string | null;
  gatewayTransactionId: string | null;
  paidAt: Date | null;
  failureReason: string | null;
  raw: unknown;
}

export interface IWebhookInput {
  headers: Record<string, string | string[] | undefined>;
  body: Record<string, unknown>;
  rawBody?: Buffer;
}

export interface IWebhookResult {
  // unique per gateway: redeliveries are recognised
  eventId: string;
  signatureValid: boolean;
  callback: ICallbackData;
  payload: Record<string, unknown>;
}

export interface IRefundInput {
  gatewayReference: string | null;
  gatewayTransactionId: string | null;
  transactionId: string;
  amount: string;
  reason: string;
}

export interface IRefundResult {
  refundReference: string;
  raw: unknown;
}

export interface IPaymentGatewayAdapter {
  gateway: PaymentGateway;
  label: string;
  methods: PaymentMethod[];
  // configured and turned on in PAYMENT_GATEWAYS
  isEnabled(): boolean;
  createCheckout(input: ICheckoutInput): Promise<ICheckoutResult>;
  parseCallback(input: {
    query: Record<string, unknown>;
    body: Record<string, unknown>;
  }): ICallbackData;
  verifyPayment(input: IVerifyInput): Promise<IVerifyResult>;
  // gateways without server-to-server notifications leave this out
  parseWebhook?(input: IWebhookInput): Promise<IWebhookResult> | IWebhookResult;
  refund?(input: IRefundInput): Promise<IRefundResult>;
}

/*
 * The gateway refused or failed. The message is safe to store on the payment.
 */
export class PaymentGatewayError extends Error {
  raw: unknown;

  constructor(message: string, raw?: unknown) {
    super(message);
    this.name = "PaymentGatewayError";
    this.raw = raw;
  }
}

export const str = (value: unknown) =>
  typeof value === "string"
    ? value
    : typeof value === "number"
      ? String(value)
      : "";
