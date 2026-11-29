import {
  PaymentGateway,
  PaymentMethod,
} from "../../../../generated/prisma/enums";
import { config } from "../../../config";
import {
  isSslcommerzConfigured,
  sslcommerzGet,
  sslcommerzPost,
} from "../../../lib/sslcommerz";
import {
  mapSslcommerzStatus,
  verifySslcommerzSignature,
} from "../payment.utils";
import {
  ICallbackData,
  IPaymentGatewayAdapter,
  IVerifyResult,
  PaymentGatewayError,
  str,
} from "./paymentGateway.interface";

/*
 * SSLCommerz hosted checkout: cards, mobile wallets (Nagad, Rocket, bKash
 * via SSLCommerz) and internet banking. The customer comes back with a
 * form POST; the IPN arrives at /payments/webhooks/sslcommerz. Both are
 * checked with the validation API before anything is trusted.
 */

type TSslResponse = Record<string, unknown>;

// narrow the hosted page to the chosen method
const CARD_GROUPS: Partial<Record<PaymentMethod, string>> = {
  CARD: "visacard,mastercard,amexcard",
  MOBILE_WALLET: "mobilebank",
  INTERNET_BANKING: "internetbank",
};

const toVerifyResult = (result: TSslResponse): IVerifyResult => {
  const status = mapSslcommerzStatus(str(result.status));
  const paidAt = str(result.tran_date);

  return {
    status,
    amount: str(result.amount) || null,
    gatewayTransactionId: str(result.bank_tran_id) || null,
    paidAt:
      status === "COMPLETED"
        ? paidAt && !Number.isNaN(new Date(paidAt).getTime())
          ? new Date(paidAt)
          : new Date()
        : null,
    failureReason:
      status === "COMPLETED"
        ? null
        : str(result.error) || str(result.failedreason) || null,
    raw: result,
  };
};

const outcomeFrom = (value: string): ICallbackData["outcome"] =>
  value === "success" || value === "failure" || value === "cancel"
    ? value
    : "unknown";

const toCallback = (
  body: Record<string, unknown>,
  outcome: ICallbackData["outcome"],
): ICallbackData => ({
  gatewayReference: null,
  transactionId: str(body.tran_id) || null,
  outcome,
  extra: str(body.val_id) ? { val_id: str(body.val_id) } : undefined,
});

export const sslcommerzAdapter: IPaymentGatewayAdapter = {
  gateway: PaymentGateway.SSLCOMMERZ,
  label: "SSLCommerz",
  methods: [
    PaymentMethod.CARD,
    PaymentMethod.MOBILE_WALLET,
    PaymentMethod.INTERNET_BANKING,
  ],

  isEnabled: () =>
    config.payment_gateways.includes("sslcommerz") && isSslcommerzConfigured(),

  createCheckout: async (input) => {
    const callback = input.callbackUrl;

    const result = await sslcommerzPost<TSslResponse>("/gwprocess/v4/api.php", {
      total_amount: input.payment.amount,
      currency: input.payment.currency,
      tran_id: input.payment.transactionId,
      success_url: `${callback}?outcome=success`,
      fail_url: `${callback}?outcome=failure`,
      cancel_url: `${callback}?outcome=cancel`,
      ipn_url: input.webhookUrl,
      cus_name: input.customer.name,
      cus_email:
        input.customer.email ||
        `${input.payment.transactionId.toLowerCase()}@customer.invalid`,
      cus_phone: input.customer.phone || "N/A",
      cus_add1: "N/A",
      cus_city: "N/A",
      cus_country: "Bangladesh",
      shipping_method: "NO",
      product_name: input.invoice.description.slice(0, 255),
      product_category: "Digital service",
      product_profile: "non-physical-goods",
      value_a: input.payment.id,
      value_b: input.invoice.invoiceNumber,
      ...(CARD_GROUPS[input.method] && {
        multi_card_name: CARD_GROUPS[input.method] as string,
      }),
    });

    const url = str(result.GatewayPageURL);
    const sessionKey = str(result.sessionkey);

    if (str(result.status) !== "SUCCESS" || !url || !sessionKey) {
      throw new PaymentGatewayError(
        str(result.failedreason) || "Failed to start the SSLCommerz checkout",
        result,
      );
    }

    return { gatewayReference: sessionKey, checkoutUrl: url, raw: result };
  },

  // POST form (tran_id, val_id, status, ...) to callback?outcome=...
  parseCallback: ({ query, body }) =>
    toCallback(body, outcomeFrom(str(query.outcome))),

  /*
   * With a val_id: the validation API. Without (reconcile sweep):
   * the transaction query by our tran_id.
   */
  verifyPayment: async ({ transactionId, callback }) => {
    const valId = callback?.extra?.val_id;

    if (valId) {
      const result = await sslcommerzGet<TSslResponse>(
        "/validator/api/validationserverAPI.php",
        { val_id: valId, v: "1" },
      );

      // a val_id for someone else's transaction is not proof of this payment
      if (str(result.tran_id) && str(result.tran_id) !== transactionId) {
        throw new PaymentGatewayError(
          "SSLCommerz validation is for another transaction",
        );
      }

      return toVerifyResult(result);
    }

    const result = await sslcommerzGet<TSslResponse>(
      "/validator/api/merchantTransIDvalidationAPI.php",
      { tran_id: transactionId },
    );

    const elements = Array.isArray(result.element)
      ? (result.element as TSslResponse[])
      : [];

    const paid = elements.find(
      (element) => mapSslcommerzStatus(str(element.status)) === "COMPLETED",
    );

    if (paid) return toVerifyResult(paid);
    if (elements[0]) return toVerifyResult(elements[0]);

    return {
      status: "PENDING",
      amount: null,
      gatewayTransactionId: null,
      paidAt: null,
      failureReason: null,
      raw: result,
    };
  },

  // IPN: form POST signed with verify_sign / verify_key
  parseWebhook: ({ body }) => {
    const status = str(body.status).toUpperCase();
    const mapped = mapSslcommerzStatus(status);

    return {
      eventId: `${str(body.tran_id)}:${str(body.val_id) || status || "unknown"}`,
      signatureValid: verifySslcommerzSignature(
        body,
        config.sslcommerz_store_password,
      ),
      callback: toCallback(
        body,
        mapped === "COMPLETED"
          ? "success"
          : mapped === "CANCELLED"
            ? "cancel"
            : mapped === "FAILED"
              ? "failure"
              : "unknown",
      ),
      payload: body,
    };
  },

  refund: async (input) => {
    if (!input.gatewayTransactionId) {
      throw new PaymentGatewayError(
        "This SSLCommerz payment has no bank transaction ID to refund",
      );
    }

    const result = await sslcommerzGet<TSslResponse>(
      "/validator/api/merchantTransIDvalidationAPI.php",
      {
        bank_tran_id: input.gatewayTransactionId,
        refund_amount: input.amount,
        refund_remarks: input.reason.slice(0, 255),
        refe_id: input.transactionId,
        v: "1",
      },
    );

    const reference = str(result.refund_ref_id);

    if (str(result.status).toLowerCase() !== "success" || !reference) {
      throw new PaymentGatewayError(
        str(result.errorReason) || "SSLCommerz refused the refund",
        result,
      );
    }

    return { refundReference: reference, raw: result };
  },
};
