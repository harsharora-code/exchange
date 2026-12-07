import { z } from "zod";
const amount = z
  .string()
  .max(50)
  .regex(/^(?:0|[1-9]\d*)(?:\.\d+)?$/, "Use a positive decimal string.")
  .refine((value) => /[1-9]/.test(value), "Amount must be greater than zero.")
  .refine((value) => {
    const [integer = "", fraction = ""] = value.split(".");
    return integer.length <= 20 && fraction.length <= 18;
  }, "Amount must fit 20 integer digits and 18 decimal places.");
// Request-shape validation. The core owns supported markets, precision and funds checks.
export const createOrderSchema = z
  .object({
    marketId: z
      .string()
      .min(3)
      .max(40)
      .regex(/^[A-Z0-9]+_[A-Z0-9]+$/),
    side: z.enum(["BUY", "SELL"]),
    type: z.enum(["LIMIT", "MARKET"]),
    quantity: amount,
    price: amount.optional(),
    postOnly: z.boolean().default(false),
    idempotencyKey: z.uuid(),
  })
  .refine(
    (order) => order.type !== "LIMIT" || !!order.price,
    "A limit price is required.",
  )
  .refine(
    (order) => order.type !== "MARKET" || !order.postOnly,
    "Post-only requires a limit order.",
  );
export const orderIdSchema = z
  .string()
  .min(1)
  .max(128)
  .regex(/^[A-Za-z0-9_-]+$/, "Invalid order ID.");
export const symbolSchema = z
  .string()
  .min(3)
  .max(40)
  .regex(/^[A-Z0-9]+_[A-Z0-9]+$/, "Use a symbol such as BTC_USDC.");
