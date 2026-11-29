import { InvoiceStatus, Role } from "../../../generated/prisma/enums";
import { roundMoney } from "../../helper/money";

// ============================================
// Constants
// ============================================

export const INVOICE_ADMIN_ROLES: Role[] = [Role.SUPER_ADMIN, Role.ADMIN];

// who can start a purchase: sellers and dealers buy plans and boosts,
// dealer managers buy boosts for the dealer's listings
export const INVOICE_BUYER_ROLES: Role[] = [
  Role.SELLER,
  Role.DEALER,
  Role.DEALER_STAFF,
];

// ============================================
// Numbers (pure, unit-tested)
// ============================================

// INV-2026-000123 (the year the invoice was issued, a global running number)
export const formatInvoiceNumber = (number: number, issuedAt: Date) =>
  `INV-${issuedAt.getUTCFullYear()}-${String(number).padStart(6, "0")}`;

/*
 * subtotal = sum of lines (a proration credit is negative), never below 0
 * discount = coupon, at most the subtotal
 * tax      = VAT% of (subtotal - discount)
 * total    = subtotal - discount + tax
 */
export const buildInvoiceTotals = (input: {
  lineAmounts: number[];
  discount: number;
  vatPercent: number;
}) => {
  const subtotal = roundMoney(
    Math.max(
      0,
      input.lineAmounts.reduce((sum, amount) => sum + amount, 0),
    ),
  );
  const discount = roundMoney(Math.min(Math.max(0, input.discount), subtotal));
  const taxable = roundMoney(subtotal - discount);
  const tax =
    input.vatPercent > 0 ? roundMoney((taxable * input.vatPercent) / 100) : 0;

  return {
    subtotal,
    discount,
    tax,
    total: roundMoney(taxable + tax),
  };
};

export const canCancelInvoice = (status: InvoiceStatus) =>
  status === InvoiceStatus.ISSUED;
