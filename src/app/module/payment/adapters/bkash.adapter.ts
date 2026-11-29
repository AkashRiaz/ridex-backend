import {
  PaymentGateway,
  PaymentMethod,
} from "../../../../generated/prisma/enums";
import { config } from "../../../config";
import { bkashRequest, isBkashConfigured } from "../../../lib/bkash";
import { mapBkashStatus, parseBkashPaymentDate } from "../payment.utils";
import {
  ICallbackData,
  IPaymentGatewayAdapter,
  IVerifyResult,
  PaymentGatewayError,
  str,
} from "./paymentGateway.interface";

/*
 * bKash tokenized checkout (create → customer pays → callback → execute).
 * bKash has no simple signed webhook, so unfinished payments are settled
 * by the hourly reconcile sweep (status query) instead.
 */

type TBkashResponse = Record<string, unknown>;

const SUCCESS = "0000";

const toVerifyResult = (result: TBkashResponse): IVerifyResult => {
  const status = mapBkashStatus(str(result.transactionStatus));

  return {
    status,
    amount: str(result.amount) || null,
    gatewayTransactionId: str(result.trxID) || null,
    paidAt:
      status === "COMPLETED"
        ? parseBkashPaymentDate(
            str(result.paymentExecuteTime) ||
              str(result.completedTime) ||
              undefined,
          )
        : null,
    failureReason:
      status === "COMPLETED" ? null : str(result.statusMessage) || null,
    raw: result,
  };
};

const queryPayment = async (paymentID: string) =>
  toVerifyResult(
    await bkashRequest<TBkashResponse>("/tokenized/checkout/payment/status", {
      paymentID,
    }),
  );

export const bkashAdapter: IPaymentGatewayAdapter = {
  gateway: PaymentGateway.BKASH,
  label: "bKash",
  methods: [PaymentMethod.MOBILE_WALLET],

  // bKash charges in BDT only
  isEnabled: () =>
    config.payment_gateways.includes("bkash") &&
    isBkashConfigured() &&
    config.currency === "BDT",

  createCheckout: async (input) => {
    const result = await bkashRequest<TBkashResponse>(
      "/tokenized/checkout/create",
      {
        mode: "0011",
        payerReference:
          input.customer.phone ||
          input.customer.email ||
          input.payment.transactionId,
        callbackURL: input.callbackUrl,
        amount: input.payment.amount,
        currency: "BDT",
        intent: "sale",
        merchantInvoiceNumber: input.payment.transactionId,
      },
    );

    const paymentID = str(result.paymentID);
    const bkashURL = str(result.bkashURL);

    if (!paymentID || !bkashURL) {
      throw new PaymentGatewayError(
        str(result.statusMessage) || "Failed to create bKash payment",
        result,
      );
    }

    return { gatewayReference: paymentID, checkoutUrl: bkashURL, raw: result };
  },

  // GET ?paymentID=...&status=success|failure|cancel
  parseCallback: ({ query }): ICallbackData => {
    const status = str(query.status);

    return {
      gatewayReference: str(query.paymentID) || null,
      transactionId: null,
      outcome:
        status === "success"
          ? "success"
          : status === "cancel"
            ? "cancel"
            : status === "failure"
              ? "failure"
              : "unknown",
    };
  },

  /*
   * After a "success" callback the payment must be executed to take the
   * money; a repeated callback (already executed) falls back to the status
   * query. Every other case asks bKash for the current status.
   */
  verifyPayment: async ({ gatewayReference, callback }) => {
    if (!gatewayReference) {
      throw new PaymentGatewayError("bKash payment ID is missing");
    }

    if (callback?.outcome === "success") {
      const executed = await bkashRequest<TBkashResponse>(
        "/tokenized/checkout/execute",
        { paymentID: gatewayReference },
      );

      if (str(executed.statusCode) === SUCCESS) {
        return toVerifyResult(executed);
      }
    }

    return queryPayment(gatewayReference);
  },

  refund: async (input) => {
    if (!input.gatewayReference || !input.gatewayTransactionId) {
      throw new PaymentGatewayError(
        "This bKash payment has no transaction ID to refund",
      );
    }

    const sku = config.app_name.toLowerCase();
    const reason = input.reason.slice(0, 255);

    // v2 refund API when BKASH_REFUND_URL is set (as in the reference), else v1.2
    const result = config.bkash_refund_url
      ? await bkashRequest<TBkashResponse>(
          "/tokenized-checkout/refund/payment/transaction",
          {
            paymentId: input.gatewayReference,
            trxId: input.gatewayTransactionId,
            refundAmount: input.amount,
            sku,
            reason,
          },
          config.bkash_refund_url,
        )
      : await bkashRequest<TBkashResponse>(
          "/tokenized/checkout/payment/refund",
          {
            paymentID: input.gatewayReference,
            trxID: input.gatewayTransactionId,
            amount: input.amount,
            sku,
            reason,
          },
        );

    // v1.2 answers refundTrxID, v2 refundTrxId
    const refundTrxID = str(result.refundTrxID) || str(result.refundTrxId);

    if (!refundTrxID) {
      throw new PaymentGatewayError(
        str(result.statusMessage) || "bKash refused the refund",
        result,
      );
    }

    return { refundReference: refundTrxID, raw: result };
  },
};
