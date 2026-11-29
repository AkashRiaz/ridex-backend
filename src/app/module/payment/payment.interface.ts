import {
  InvoicePurpose,
  PaymentGateway,
  PaymentMethod,
  PaymentStatus,
} from "../../../generated/prisma/enums";

export interface ICreateCheckoutPayload {
  invoiceId: string;
  gateway: PaymentGateway;
  method: PaymentMethod;
}

export interface IMockCompletePayload {
  outcome: "success" | "failure" | "cancel";
}

export interface IRefundPaymentPayload {
  reason: string;
  // also undo what the payment bought (end the plan period, cancel the boost)
  revokeBenefits: boolean;
}

// event payload (appEvents)
export interface IPaymentRef {
  paymentId: string;
  invoiceId: string;
  invoiceNumber: string;
  userId: string;
  amount: number;
  currency: string;
  gateway: PaymentGateway;
  purpose: InvoicePurpose;
}

export interface IPaymentFailedEvent extends IPaymentRef {
  status: PaymentStatus;
  reason: string | null;
}

// BullMQ job payload (notification-email queue): the paid invoice as an email
export interface IInvoicePaidEmailJob {
  invoiceId: string;
}
