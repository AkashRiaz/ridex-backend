import { Prisma } from "../../generated/prisma/client";

/*
 * Billing amounts are stored as Decimal(12, 2) and calculated as numbers
 * rounded to 2 decimals (amounts stay far below float precision limits).
 */

export const roundMoney = (value: number) =>
  Math.round((value + Number.EPSILON) * 100) / 100;

export const toNumber = (
  value: Prisma.Decimal | number | string | null | undefined,
) => (value === null || value === undefined ? 0 : Number(value));

// same amount to the cent (gateway amounts arrive as strings: "499.00")
export const isSameAmount = (
  a: Prisma.Decimal | number | string,
  b: Prisma.Decimal | number | string,
) => Math.round(Number(a) * 100) === Math.round(Number(b) * 100);
