import httpStatus from "http-status";
import { PaymentGateway } from "../../../../generated/prisma/enums";
import { AppError } from "../../../utils/AppError";
import { bkashAdapter } from "./bkash.adapter";
import { mockAdapter } from "./mock.adapter";
import { IPaymentGatewayAdapter } from "./paymentGateway.interface";
import { sslcommerzAdapter } from "./sslcommerz.adapter";

/*
 * Gateway registry. INTERNAL (nothing to charge) has no adapter.
 * Nagad direct, Stripe and others plug in here with the same interface.
 */
const ADAPTERS: Partial<Record<PaymentGateway, IPaymentGatewayAdapter>> = {
  BKASH: bkashAdapter,
  SSLCOMMERZ: sslcommerzAdapter,
  MOCK: mockAdapter,
};

/*
 * New checkouts need an enabled gateway. Settling an existing payment
 * (callback, webhook, reconcile, refund) works even if the gateway was
 * turned off since, so money already taken is never stranded.
 */
export const getPaymentAdapter = (
  gateway: PaymentGateway,
  options: { requireEnabled: boolean } = { requireEnabled: true },
) => {
  const adapter = ADAPTERS[gateway];

  if (!adapter || (options.requireEnabled && !adapter.isEnabled())) {
    throw new AppError(
      httpStatus.BAD_REQUEST,
      "This payment method is not available right now",
    );
  }

  return adapter;
};

export const getEnabledAdapters = () =>
  Object.values(ADAPTERS).filter((adapter) => adapter.isEnabled());
