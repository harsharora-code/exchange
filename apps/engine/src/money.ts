import { Prisma } from "@repo/db/client";

// A separate constructor avoids changing Prisma's process-wide Decimal settings.
export const Decimal = Prisma.Decimal.clone({ precision: 100 });
export type Money = Prisma.Decimal;
export const d = (value: Prisma.Decimal | string | number) =>
  new Decimal(value);
export const zero = () => d(0);

/** Every value must round-trip through NUMERIC(38,18) without rounding. */
export function fitsStorage(value: Money): boolean {
  return (
    value.isFinite() &&
    value.decimalPlaces() <= 18 &&
    value.abs().lt("100000000000000000000")
  );
}
