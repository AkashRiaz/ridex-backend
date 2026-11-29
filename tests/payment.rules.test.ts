import crypto from "node:crypto";
import { describe, expect, it } from "vitest";
import { isSameAmount, roundMoney } from "../src/app/helper/money";
import {
  buildInvoiceTotals,
  canCancelInvoice,
  formatInvoiceNumber,
} from "../src/app/module/invoice/invoice.utils";
import { CreateInvoiceZodSchema } from "../src/app/module/invoice/invoice.validation";
import {
  IDEMPOTENCY_KEY_REGEX,
  decidePaymentCompletion,
  generatePaymentTransactionId,
  isSameCheckoutRequest,
  mapBkashStatus,
  mapSslcommerzStatus,
  outcomeForStatus,
  parseBkashPaymentDate,
  paymentRedirectUrl,
  signMockWebhook,
  verifyMockSignature,
  verifySslcommerzSignature,
} from "../src/app/module/payment/payment.utils";
import {
  CreateCheckoutZodSchema,
  RefundPaymentZodSchema,
} from "../src/app/module/payment/payment.validation";

const PAYMENT_ID = "11111111-1111-4111-8111-111111111111";
const OTHER_PAYMENT_ID = "22222222-2222-4222-8222-222222222222";
const INVOICE_ID = "33333333-3333-4333-8333-333333333333";

// ============================================
// Money and invoice totals
// ============================================

describe("money helpers", () => {
  it("rounds to cents and compares gateway strings to decimals", () => {
    expect(roundMoney(10.005)).toBe(10.01);
    expect(roundMoney(0.1 + 0.2)).toBe(0.3);
    expect(isSameAmount("499.00", 499)).toBe(true);
    expect(isSameAmount("499.01", 499)).toBe(false);
  });
});

describe("buildInvoiceTotals", () => {
  it("adds VAT on the discounted amount", () => {
    expect(
      buildInvoiceTotals({
        lineAmounts: [1000],
        discount: 100,
        vatPercent: 15,
      }),
    ).toEqual({ subtotal: 1000, discount: 100, tax: 135, total: 1035 });
  });

  it("subtracts a proration credit line and never goes below zero", () => {
    expect(
      buildInvoiceTotals({
        lineAmounts: [2499, -300],
        discount: 0,
        vatPercent: 0,
      }),
    ).toEqual({ subtotal: 2199, discount: 0, tax: 0, total: 2199 });

    expect(
      buildInvoiceTotals({
        lineAmounts: [100, -500],
        discount: 0,
        vatPercent: 0,
      }).total,
    ).toBe(0);
  });

  it("caps the discount at the subtotal (100% coupon = free)", () => {
    const totals = buildInvoiceTotals({
      lineAmounts: [299],
      discount: 1000,
      vatPercent: 15,
    });

    expect(totals.discount).toBe(299);
    expect(totals.total).toBe(0);
  });
});

describe("invoice numbers", () => {
  it("formats the year and a zero-padded running number", () => {
    expect(formatInvoiceNumber(123, new Date("2026-11-26T10:00:00Z"))).toBe(
      "INV-2026-000123",
    );
  });

  it("only unpaid invoices can be cancelled", () => {
    expect(canCancelInvoice("ISSUED")).toBe(true);
    expect(canCancelInvoice("PAID")).toBe(false);
    expect(canCancelInvoice("REFUNDED")).toBe(false);
  });
});

// ============================================
// Completion decision (idempotency)
// ============================================

describe("decidePaymentCompletion", () => {
  const base = {
    paymentId: PAYMENT_ID,
    paymentStatus: "PROCESSING" as const,
    invoiceStatus: "ISSUED" as const,
    invoicePaidPaymentId: null,
    amountMatches: true,
  };

  it("applies a confirmed payment to an unpaid invoice", () => {
    expect(decidePaymentCompletion(base)).toEqual({ action: "apply" });
  });

  it("does nothing on a repeated callback or webhook", () => {
    expect(
      decidePaymentCompletion({ ...base, paymentStatus: "COMPLETED" }),
    ).toEqual({ action: "already" });

    expect(
      decidePaymentCompletion({
        ...base,
        invoiceStatus: "PAID",
        invoicePaidPaymentId: PAYMENT_ID,
      }),
    ).toEqual({ action: "already" });

    expect(
      decidePaymentCompletion({ ...base, paymentStatus: "REFUNDED" }),
    ).toEqual({ action: "already" });
  });

  it("flags a second payment for an already paid invoice", () => {
    const result = decidePaymentCompletion({
      ...base,
      invoiceStatus: "PAID",
      invoicePaidPaymentId: OTHER_PAYMENT_ID,
    });

    expect(result.action).toBe("review");
  });

  it("flags an amount mismatch before anything else", () => {
    const result = decidePaymentCompletion({ ...base, amountMatches: false });

    expect(result).toMatchObject({ action: "review" });
  });

  it("flags money that arrives after the invoice was cancelled", () => {
    expect(
      decidePaymentCompletion({ ...base, invoiceStatus: "CANCELLED" }).action,
    ).toBe("review");
  });

  it("still accepts a locally cancelled checkout that was paid", () => {
    expect(
      decidePaymentCompletion({ ...base, paymentStatus: "CANCELLED" }),
    ).toEqual({ action: "apply" });
  });
});

describe("idempotency keys", () => {
  it("accepts UUIDs and rejects short or odd keys", () => {
    expect(IDEMPOTENCY_KEY_REGEX.test(crypto.randomUUID())).toBe(true);
    expect(IDEMPOTENCY_KEY_REGEX.test("short")).toBe(false);
    expect(IDEMPOTENCY_KEY_REGEX.test("has spaces in it")).toBe(false);
  });

  it("matches only the same invoice, gateway and method", () => {
    const existing = {
      invoiceId: INVOICE_ID,
      gateway: "BKASH" as const,
      method: "MOBILE_WALLET",
    };

    expect(isSameCheckoutRequest(existing, { ...existing })).toBe(true);
    expect(
      isSameCheckoutRequest(existing, { ...existing, gateway: "SSLCOMMERZ" }),
    ).toBe(false);
    expect(
      isSameCheckoutRequest(existing, { ...existing, method: "CARD" }),
    ).toBe(false);
  });

  it("generates reference-style transaction ids", () => {
    expect(generatePaymentTransactionId()).toMatch(/^PAY-\d{13}-\d{4}$/);
  });
});

// ============================================
// Gateway statuses and signatures
// ============================================

describe("gateway status mapping", () => {
  it("maps bKash transaction statuses", () => {
    expect(mapBkashStatus("Completed")).toBe("COMPLETED");
    expect(mapBkashStatus("Initiated")).toBe("PENDING");
    expect(mapBkashStatus("Cancelled")).toBe("CANCELLED");
    expect(mapBkashStatus("Failed")).toBe("FAILED");
    expect(mapBkashStatus(undefined)).toBe("PENDING");
  });

  it("maps SSLCommerz statuses", () => {
    expect(mapSslcommerzStatus("VALID")).toBe("COMPLETED");
    expect(mapSslcommerzStatus("VALIDATED")).toBe("COMPLETED");
    expect(mapSslcommerzStatus("UNATTEMPTED")).toBe("PENDING");
    expect(mapSslcommerzStatus("CANCELLED")).toBe("CANCELLED");
    expect(mapSslcommerzStatus("EXPIRED")).toBe("FAILED");
  });

  it("parses bKash's colon-millisecond dates", () => {
    expect(
      parseBkashPaymentDate("2026-09-05T17:49:14:517 GMT+0600").toISOString(),
    ).toBe("2026-09-05T11:49:14.517Z");
  });

  it("sends each final status to its result page", () => {
    expect(outcomeForStatus("COMPLETED")).toBe("success");
    expect(outcomeForStatus("CANCELLED")).toBe("cancel");
    expect(outcomeForStatus("FAILED")).toBe("failed");
    expect(outcomeForStatus("PROCESSING")).toBe("pending");
    expect(paymentRedirectUrl("success", { invoiceId: INVOICE_ID })).toMatch(
      new RegExp(`/payment/success\\?invoiceId=${INVOICE_ID}$`),
    );
  });
});

describe("verifySslcommerzSignature", () => {
  const md5 = (value: string) =>
    crypto.createHash("md5").update(value).digest("hex");

  const sign = (body: Record<string, string>, password: string) => {
    const keys = body.verify_key.split(",");
    const fields: Record<string, string> = {};
    for (const key of keys) fields[key] = body[key];
    fields.store_passwd = md5(password);
    return md5(
      Object.keys(fields)
        .sort()
        .map((key) => `${key}=${fields[key]}`)
        .join("&"),
    );
  };

  const body = {
    tran_id: "PAY-1-1000",
    val_id: "VAL123",
    amount: "499.00",
    status: "VALID",
    verify_key: "amount,status,tran_id,val_id",
  };

  it("accepts the gateway's signature", () => {
    const signed = { ...body, verify_sign: sign(body, "store-pass") };

    expect(verifySslcommerzSignature(signed, "store-pass")).toBe(true);
  });

  it("rejects a tampered amount or a wrong password", () => {
    const signed = { ...body, verify_sign: sign(body, "store-pass") };

    expect(
      verifySslcommerzSignature({ ...signed, amount: "1.00" }, "store-pass"),
    ).toBe(false);
    expect(verifySslcommerzSignature(signed, "other-pass")).toBe(false);
    expect(verifySslcommerzSignature(body, "store-pass")).toBe(false);
  });
});

describe("mock webhook signature", () => {
  it("is an HMAC of the raw body", () => {
    const raw = Buffer.from(
      JSON.stringify({ eventId: "evt_1", outcome: "success" }),
    );
    const signature = signMockWebhook(raw, "secret");

    expect(verifyMockSignature(raw, signature, "secret")).toBe(true);
    expect(verifyMockSignature(raw, signature, "other")).toBe(false);
    expect(verifyMockSignature(Buffer.from("{}"), signature, "secret")).toBe(
      false,
    );
    expect(verifyMockSignature(raw, undefined, "secret")).toBe(false);
  });
});

// ============================================
// Validation
// ============================================

describe("payment validation", () => {
  it("needs an invoice, gateway and method", () => {
    expect(
      CreateCheckoutZodSchema.safeParse({
        invoiceId: INVOICE_ID,
        gateway: "BKASH",
        method: "MOBILE_WALLET",
      }).success,
    ).toBe(true);

    // INTERNAL is never chosen by a client
    expect(
      CreateCheckoutZodSchema.safeParse({
        invoiceId: INVOICE_ID,
        gateway: "INTERNAL",
        method: "NONE",
      }).success,
    ).toBe(false);
  });

  it("defaults refunds to undoing the purchase", () => {
    const result = RefundPaymentZodSchema.parse({ reason: "Customer request" });

    expect(result.revokeBenefits).toBe(true);
  });

  it("never accepts an amount from the client when creating an invoice", () => {
    const parsed = CreateInvoiceZodSchema.parse({
      purpose: "BOOST",
      listingId: INVOICE_ID,
      boostPackageId: PAYMENT_ID,
      couponCode: "welcome10",
      total: 1,
    });

    expect(parsed).not.toHaveProperty("total");
    expect(parsed.couponCode).toBe("WELCOME10");
  });

  it("requires a billing cycle for plans", () => {
    expect(
      CreateInvoiceZodSchema.safeParse({
        purpose: "SUBSCRIPTION",
        planId: PAYMENT_ID,
      }).success,
    ).toBe(false);
  });
});
