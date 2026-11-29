import {
  BillingCycle,
  BoostType,
  InvoiceItemType,
} from "../../../generated/prisma/enums";
import { TPlanChangeKind } from "../subscription/subscription.utils";

export type ICreateInvoicePayload =
  | {
      purpose: "SUBSCRIPTION";
      planId: string;
      billingCycle: BillingCycle;
      couponCode?: string;
    }
  | {
      purpose: "BOOST";
      listingId: string;
      boostPackageId: string;
      couponCode?: string;
    };

export interface ICancelInvoicePayload {
  reason?: string;
}

// one line before it is written (amount = quantity × unitPrice)
export interface IInvoiceLine {
  type: InvoiceItemType;
  description: string;
  quantity: number;
  unitPrice: number;
  amount: number;
  refId: string | null;
  metadata: Record<string, string | number | null> | null;
}

/*
 * A priced purchase: the lines, who is billed and what gets fulfilled.
 * Built by InvoiceService.priceInvoice for quotes and new invoices.
 */
export interface IPricedInvoice {
  // the account that owns the invoice (the dealer when a manager buys a boost)
  billedUserId: string;
  purpose: "SUBSCRIPTION" | "BOOST";
  lines: IInvoiceLine[];
  planId: string | null;
  billingCycle: BillingCycle | null;
  listingId: string | null;
  boostPackageId: string | null;
  // subscription purchases: how the plan changes, and when the new period runs
  change: {
    kind: TPlanChangeKind;
    startsAt: Date;
    endsAt: Date;
  } | null;
  // boost purchases: when this boost would run if paid now
  boost: { type: BoostType; startsAt: Date; endsAt: Date } | null;
  // what the coupon applies to (subtotal after any credit)
  discountBase: number;
}

// Invoice.fulfilment (JSON): what paying did, so a refund can undo exactly that
export type TInvoiceFulfilment =
  | {
      kind: TPlanChangeKind | "grant";
      subscriptionId: string;
      // the subscription replaced by an upgrade (cancelled at payment time)
      replacedSubscriptionId: string | null;
      previousPeriodEnd: string | null;
      newPeriodEnd: string;
    }
  | {
      kind: "boost";
      boostId: string;
    };
