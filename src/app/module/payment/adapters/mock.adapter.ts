import crypto from "node:crypto";
import {
  PaymentGateway,
  PaymentMethod,
} from "../../../../generated/prisma/enums";
import { config } from "../../../config";
import { redisClient } from "../../../lib/redis";
import { TGatewayStatus, verifyMockSignature } from "../payment.utils";
import {
  ICallbackData,
  IPaymentGatewayAdapter,
  PaymentGatewayError,
  str,
} from "./paymentGateway.interface";

/*
 * A fake gateway for development and tests: the "customer" picks an
 * outcome on the frontend page /payment/mock, and the state lives in
 * Redis like a real gateway's would. Never enabled in production.
 */

type TMockState = { status: TGatewayStatus; amount: string };

const STATE_TTL_SECONDS = 3 * 24 * 60 * 60;

const stateKey = (reference: string) => `payment-mock:${reference}`;

const readState = async (reference: string): Promise<TMockState | null> => {
  const value = await redisClient.get(stateKey(reference));
  return value ? (JSON.parse(value) as TMockState) : null;
};

const writeState = (reference: string, state: TMockState) =>
  redisClient.set(stateKey(reference), JSON.stringify(state), {
    expiration: { type: "EX", value: STATE_TTL_SECONDS },
  });

const OUTCOME_STATUS: Record<ICallbackData["outcome"], TGatewayStatus | null> =
  {
    success: "COMPLETED",
    failure: "FAILED",
    cancel: "CANCELLED",
    unknown: null,
  };

export const mockAdapter: IPaymentGatewayAdapter = {
  gateway: PaymentGateway.MOCK,
  label: "Test payment",
  methods: [
    PaymentMethod.MOBILE_WALLET,
    PaymentMethod.CARD,
    PaymentMethod.INTERNET_BANKING,
  ],

  isEnabled: () =>
    config.payment_gateways.includes("mock") &&
    config.node_env !== "production",

  createCheckout: async (input) => {
    const reference = `MOCK-${crypto.randomUUID()}`;

    await writeState(reference, {
      status: "PENDING",
      amount: input.payment.amount,
    });

    return {
      gatewayReference: reference,
      checkoutUrl: `${config.frontend_url}/payment/mock?paymentId=${input.payment.id}`,
      raw: { reference },
    };
  },

  // GET ?ref=...&outcome=success|failure|cancel
  parseCallback: ({ query }) => {
    const outcome = str(query.outcome);

    return {
      gatewayReference: str(query.ref) || null,
      transactionId: null,
      outcome:
        outcome === "success" || outcome === "failure" || outcome === "cancel"
          ? outcome
          : "unknown",
    };
  },

  /*
   * The customer's choice (a callback outcome) is the "payment" itself:
   * it moves a PENDING state once; later calls just read the state.
   */
  verifyPayment: async ({ gatewayReference, callback }) => {
    if (!gatewayReference) {
      throw new PaymentGatewayError("Mock payment reference is missing");
    }

    const state = await readState(gatewayReference);

    if (!state) {
      throw new PaymentGatewayError("Unknown mock payment");
    }

    const next = callback ? OUTCOME_STATUS[callback.outcome] : null;

    if (next && state.status === "PENDING") {
      state.status = next;
      await writeState(gatewayReference, state);
    }

    return {
      status: state.status,
      amount: state.amount,
      gatewayTransactionId:
        state.status === "COMPLETED"
          ? `MOCKTRX-${gatewayReference.slice(-8).toUpperCase()}`
          : null,
      paidAt: state.status === "COMPLETED" ? new Date() : null,
      failureReason:
        state.status === "FAILED"
          ? "Declined by the test gateway"
          : state.status === "CANCELLED"
            ? "Cancelled at the test gateway"
            : null,
      raw: { ...state, reference: gatewayReference },
    };
  },

  // body { eventId, gatewayReference, outcome }, header x-mock-signature
  parseWebhook: ({ headers, body, rawBody }) => {
    const signature = headers["x-mock-signature"];
    const outcome = str(body.outcome);

    return {
      eventId: str(body.eventId),
      signatureValid: verifyMockSignature(
        rawBody,
        Array.isArray(signature) ? signature[0] : signature,
        config.mock_payment_webhook_secret,
      ),
      callback: {
        gatewayReference: str(body.gatewayReference) || null,
        transactionId: null,
        outcome:
          outcome === "success" || outcome === "failure" || outcome === "cancel"
            ? outcome
            : "unknown",
      },
      payload: body,
    };
  },

  refund: async () => ({
    refundReference: `MOCKREF-${crypto.randomBytes(4).toString("hex").toUpperCase()}`,
    raw: { refunded: true },
  }),
};
