import { z } from "zod";

export const eventsQuerySchema = z.strictObject({
  after: z
    .string()
    .max(19)
    .regex(/^(?:0|[1-9]\d*)$/)
    .refine(
      (value) =>
        value.length <= 19 &&
        /^(?:0|[1-9]\d*)$/.test(value) &&
        BigInt(value) <= 9223372036854775807n,
    )
    .default("0"),
  limit: z.coerce.number().int().min(1).max(100).default(50),
});
