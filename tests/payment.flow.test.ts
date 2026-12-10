import bcrypt from "bcrypt";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import app from "../src/app";
import { config } from "../src/app/config";
import { prisma } from "../src/app/lib/prisma";
import { redisClient } from "../src/app/lib/redis";
import { signMockWebhook } from "../src/app/module/payment/payment.utils";
import { Role } from "../src/generated/prisma/enums";

/*
 * End-to-end payment flow with the mock gateway:
 * quote → invoice (with a coupon) → checkout (idempotent) → signed webhook
 * → invoice paid + subscription active → refund (super admin only).
 * Also: forged and repeated webhooks, an amount mismatch, other users' invoices.
 * Runs only when DATABASE_URL_TEST is set (see vitest.config.ts).
 * Every row it creates is removed afterwards; Redis keys are unique to this run.
 */
const isIntegration = process.env.RIDEX_INTEGRATION === "true";

// background jobs (emails, expiry) are not part of this flow
vi.mock("../src/app/lib/queue", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../src/app/lib/queue")>()),
  enqueueJob: vi.fn(async () => undefined),
}));

const runId = Date.now();
const TEST_DOMAIN = "pay.ridex.test";
const password = "Ride@2026x";
const api = "/api/v1";
const couponCode = `TEST${String(runId).slice(-8)}`;
const planCode = `test-pro-${runId}`;
const PLAN_PRICE = 1000;
const COUPON_PERCENT = 10;

const emailOf = (name: string) => `${name}.${runId}@${TEST_DOMAIN}`;

const login = async (name: string) => {
  const res = await request(app)
    .post(`${api}/auth/login`)
    .send({ identifier: emailOf(name), password });
  expect(res.status).toBe(200);
  return res.body.data.accessToken as string;
};

// the mock gateway's webhook: exact bytes are signed, like a real gateway
const sendWebhook = (
  body: Record<string, unknown>,
  secret = config.mock_payment_webhook_secret,
) => {
  const raw = JSON.stringify(body);
  return request(app)
    .post(`${api}/payments/webhooks/mock`)
    .set("Content-Type", "application/json")
    .set("x-mock-signature", signMockWebhook(raw, secret))
    .send(raw);
};

describe.skipIf(!isIntegration)("payment flow (integration)", () => {
  const tokens: Record<string, string> = {};
  const userIds: Record<string, string> = {};
  let planId = "";
  let couponId = "";

  beforeAll(async () => {
    await redisClient.connect();

    const hashed = await bcrypt.hash(password, 4);
    const users: [string, Role][] = [
      ["seller", Role.SELLER],
      ["other", Role.SELLER],
      ["admin", Role.ADMIN],
      ["super", Role.SUPER_ADMIN],
    ];

    for (const [name, role] of users) {
      const user = await prisma.user.create({
        data: {
          name: `Pay ${name}`,
          email: emailOf(name),
          password: hashed,
          role,
          emailVerified: true,
        },
      });
      userIds[name] = user.id;
    }

    const plan = await prisma.plan.create({
      data: {
        code: planCode,
        name: `Test Pro ${runId}`,
        audience: "SELLER",
        priceMonthly: PLAN_PRICE,
        priceYearly: 0,
        maxActiveListings: 20,
        featuredCredits: 2,
      },
    });
    planId = plan.id;

    const coupon = await prisma.coupon.create({
      data: {
        code: couponCode,
        discountType: "PERCENT",
        value: COUPON_PERCENT,
        appliesTo: "SUBSCRIPTION",
      },
    });
    couponId = coupon.id;

    for (const name of Object.keys(userIds)) tokens[name] = await login(name);
  });

  afterAll(async () => {
    const ids = Object.values(userIds);
    await prisma.paymentWebhookEvent.deleteMany({
      where: { eventId: { startsWith: `evt-${runId}` } },
    });
    await prisma.payment.deleteMany({ where: { userId: { in: ids } } });
    await prisma.invoice.deleteMany({ where: { userId: { in: ids } } });
    await prisma.subscription.deleteMany({ where: { userId: { in: ids } } });
    await prisma.user.deleteMany({ where: { id: { in: ids } } });
    await prisma.coupon.deleteMany({ where: { id: couponId } });
    await prisma.plan.deleteMany({ where: { id: planId } });
    await redisClient.quit();
    await prisma.$disconnect();
  });

  const purchase = {
    purpose: "SUBSCRIPTION",
    billingCycle: "MONTHLY",
  } as const;
  let invoice: {
    id: string;
    total: number;
    discount: number;
    subtotal: number;
    tax: number;
  };
  let checkout: { paymentId: string; status: string; amount: number };
  let gatewayReference = "";

  it("quotes the plan with the coupon applied (nothing reserved)", async () => {
    const res = await request(app)
      .post(`${api}/invoices/quote`)
      .set("Authorization", `Bearer ${tokens.seller}`)
      .send({ ...purchase, planId, couponCode });

    expect(res.status).toBe(200);
    expect(res.body.data.coupon.valid).toBe(true);
    expect(res.body.data.subtotal).toBe(PLAN_PRICE);
    expect(res.body.data.discount).toBe((PLAN_PRICE * COUPON_PERCENT) / 100);
    expect(
      await prisma.invoice.count({ where: { userId: userIds.seller } }),
    ).toBe(0);
  });

  it("issues an invoice priced by the server", async () => {
    const res = await request(app)
      .post(`${api}/invoices`)
      .set("Authorization", `Bearer ${tokens.seller}`)
      // a client-sent amount is ignored
      .send({ ...purchase, planId, couponCode, total: 1 });

    expect(res.status).toBe(201);
    invoice = res.body.data;
    expect(res.body.data.status).toBe("ISSUED");
    expect(invoice.subtotal).toBe(PLAN_PRICE);
    expect(invoice.discount).toBe(100);
    expect(invoice.total).toBeCloseTo(
      invoice.subtotal - invoice.discount + invoice.tax,
      2,
    );
  });

  it("hides the invoice from other users", async () => {
    const res = await request(app)
      .get(`${api}/invoices/${invoice.id}`)
      .set("Authorization", `Bearer ${tokens.other}`);
    expect(res.status).toBe(404);
  });

  it("starts a checkout, and a retry with the same Idempotency-Key returns it", async () => {
    const key = `test-${runId}-checkout`;
    const send = () =>
      request(app)
        .post(`${api}/payments/checkout`)
        .set("Authorization", `Bearer ${tokens.seller}`)
        .set("Idempotency-Key", key)
        .send({ invoiceId: invoice.id, gateway: "MOCK", method: "CARD" });

    const first = await send();
    expect(first.status).toBe(201);
    checkout = first.body.data;
    expect(checkout.status).toBe("PROCESSING");
    expect(checkout.amount).toBe(invoice.total);
    expect(first.body.data.paymentURL).toContain("/payment/mock");

    const retry = await send();
    expect(retry.status).toBe(201);
    expect(retry.body.data.paymentId).toBe(checkout.paymentId);
    expect(
      await prisma.payment.count({ where: { invoiceId: invoice.id } }),
    ).toBe(1);

    const payment = await prisma.payment.findUniqueOrThrow({
      where: { id: checkout.paymentId },
    });
    gatewayReference = payment.gatewayReference as string;
    expect(gatewayReference).toMatch(/^MOCK-/);
  });

  it("rejects a webhook with a bad signature and changes nothing", async () => {
    const res = await sendWebhook(
      { eventId: `evt-${runId}-1`, gatewayReference, outcome: "success" },
      "not-the-secret",
    );

    expect(res.status).toBe(401);
    const payment = await prisma.payment.findUniqueOrThrow({
      where: { id: checkout.paymentId },
    });
    expect(payment.status).toBe("PROCESSING");
  });

  it("a signed webhook pays the invoice, even after a forged one used its event ID", async () => {
    const res = await sendWebhook({
      eventId: `evt-${runId}-1`,
      gatewayReference,
      outcome: "success",
    });

    expect(res.status).toBe(200);
    expect(res.body.data).toMatchObject({
      received: true,
      duplicate: false,
      status: "COMPLETED",
    });

    const paid = await prisma.invoice.findUniqueOrThrow({
      where: { id: invoice.id },
    });
    expect(paid.status).toBe("PAID");
    expect(paid.paidAt).not.toBeNull();

    const payment = await prisma.payment.findUniqueOrThrow({
      where: { id: checkout.paymentId },
    });
    expect(payment.status).toBe("COMPLETED");
    expect(payment.needsReview).toBe(false);

    const subscription = await prisma.subscription.findFirstOrThrow({
      where: { userId: userIds.seller },
    });
    expect(subscription).toMatchObject({
      planId,
      status: "ACTIVE",
      featuredCreditsLeft: 2,
    });

    // reserved when the invoice was issued, redeemed once it is paid
    const coupon = await prisma.coupon.findUniqueOrThrow({
      where: { id: couponId },
    });
    expect(coupon.redemptionsCount).toBe(1);
    const redemption = await prisma.couponRedemption.findFirstOrThrow({
      where: { invoiceId: invoice.id },
    });
    expect(redemption.status).toBe("REDEEMED");
  });

  it("ignores the same webhook sent again", async () => {
    const res = await sendWebhook({
      eventId: `evt-${runId}-1`,
      gatewayReference,
      outcome: "success",
    });

    expect(res.status).toBe(200);
    expect(res.body.data.duplicate).toBe(true);
    expect(
      await prisma.subscription.count({ where: { userId: userIds.seller } }),
    ).toBe(1);
  });

  it("a later event for the same payment changes nothing", async () => {
    const res = await sendWebhook({
      eventId: `evt-${runId}-2`,
      gatewayReference,
      outcome: "success",
    });

    expect(res.status).toBe(200);
    expect(
      await prisma.subscription.count({ where: { userId: userIds.seller } }),
    ).toBe(1);
    const coupon = await prisma.coupon.findUniqueOrThrow({
      where: { id: couponId },
    });
    expect(coupon.redemptionsCount).toBe(1);
  });

  it("does not reuse the coupon for the same user", async () => {
    const res = await request(app)
      .post(`${api}/coupons/validate`)
      .set("Authorization", `Bearer ${tokens.seller}`)
      .send({ ...purchase, planId, couponCode });

    // the seller may not be able to buy the plan again; either way the coupon is not valid
    if (res.status === 200) expect(res.body.data.coupon.valid).toBe(false);
    else expect(res.status).toBeGreaterThanOrEqual(400);
  });

  it("flags a payment whose gateway amount does not match, without paying the invoice", async () => {
    const created = await request(app)
      .post(`${api}/invoices`)
      .set("Authorization", `Bearer ${tokens.other}`)
      .send({ ...purchase, planId });
    expect(created.status).toBe(201);

    const started = await request(app)
      .post(`${api}/payments/checkout`)
      .set("Authorization", `Bearer ${tokens.other}`)
      .send({
        invoiceId: created.body.data.id,
        gateway: "MOCK",
        method: "MOBILE_WALLET",
      });
    expect(started.status).toBe(201);

    // the "gateway" reports a smaller amount than the invoice
    const payment = await prisma.payment.findUniqueOrThrow({
      where: { id: started.body.data.paymentId },
    });
    const stateKey = `payment-mock:${payment.gatewayReference}`;
    const state = JSON.parse((await redisClient.get(stateKey)) as string);
    await redisClient.set(
      stateKey,
      JSON.stringify({ ...state, amount: "1.00" }),
      {
        expiration: { type: "EX", value: 600 },
      },
    );

    const completed = await request(app)
      .post(`${api}/payments/mock/${payment.id}/complete`)
      .set("Authorization", `Bearer ${tokens.other}`)
      .send({ outcome: "success" });
    expect(completed.status).toBe(200);

    const after = await prisma.payment.findUniqueOrThrow({
      where: { id: payment.id },
    });
    expect(after.needsReview).toBe(true);
    expect(after.failureReason).toMatch(/does not match/);
    const open = await prisma.invoice.findUniqueOrThrow({
      where: { id: created.body.data.id },
    });
    expect(open.status).toBe("ISSUED");
    expect(
      await prisma.subscription.count({ where: { userId: userIds.other } }),
    ).toBe(0);
  });

  it("only a super admin can refund", async () => {
    const res = await request(app)
      .post(`${api}/payments/${checkout.paymentId}/refund`)
      .set("Authorization", `Bearer ${tokens.admin}`)
      .send({ reason: "Customer asked" });
    expect(res.status).toBe(403);

    const seller = await request(app)
      .post(`${api}/payments/${checkout.paymentId}/refund`)
      .set("Authorization", `Bearer ${tokens.seller}`)
      .send({ reason: "Customer asked" });
    expect(seller.status).toBe(403);
  });

  it("a refund undoes the purchase", async () => {
    const res = await request(app)
      .post(`${api}/payments/${checkout.paymentId}/refund`)
      .set("Authorization", `Bearer ${tokens.super}`)
      .send({ reason: "Customer asked" });
    expect(res.status).toBe(200);

    const payment = await prisma.payment.findUniqueOrThrow({
      where: { id: checkout.paymentId },
    });
    expect(payment.status).toBe("REFUNDED");
    const refunded = await prisma.invoice.findUniqueOrThrow({
      where: { id: invoice.id },
    });
    expect(refunded.status).toBe("REFUNDED");
    const subscription = await prisma.subscription.findFirstOrThrow({
      where: { userId: userIds.seller },
    });
    expect(subscription.status).toBe("CANCELLED");

    const again = await request(app)
      .post(`${api}/payments/${checkout.paymentId}/refund`)
      .set("Authorization", `Bearer ${tokens.super}`)
      .send({ reason: "Customer asked" });
    expect(again.status).toBeGreaterThanOrEqual(400);
  });

  it("unknown gateways and prototype names are 404, not 500", async () => {
    const res = await request(app)
      .post(`${api}/payments/webhooks/constructor`)
      .set("Content-Type", "application/json")
      .send("{}");
    expect(res.status).toBe(404);
  });
});
