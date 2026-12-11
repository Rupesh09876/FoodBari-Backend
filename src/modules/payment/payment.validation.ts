import { z } from "zod";
import { PaymentMethod } from "../../generated/prisma/enums.js";

export const recordReceiptSchema = z
  .object({
    amount: z
      .union([
        z.number({ message: "Amount must be a number" }).positive("Amount must be greater than 0"),
        z
          .string()
          .regex(
            /^\d+(\.\d{1,2})?$/,
            "Amount must be a positive decimal with at most 2 decimal places"
          )
          .refine((val) => parseFloat(val) > 0, "Amount must be greater than 0"),
      ])
      .transform((val) => (typeof val === "number" ? val.toFixed(2) : parseFloat(val).toFixed(2))),
    payment_method: z.enum(
      [
        PaymentMethod.ESEWA,
        PaymentMethod.KHALTI,
        PaymentMethod.BANK_TRANSFER,
        PaymentMethod.OTHER_MANUAL,
      ],
      {
        message: "Invalid payment method. Supported: ESEWA, KHALTI, BANK_TRANSFER, OTHER_MANUAL",
      }
    ),
    transaction_reference: z
      .string()
      .trim()
      .min(1, "Transaction reference is required")
      .max(100, "Transaction reference cannot exceed 100 characters"),
    notes: z
      .string()
      .trim()
      .max(500, "Notes cannot exceed 500 characters")
      .optional()
      .nullable(),
  })
  .strict();

export const paymentIdParamSchema = z
  .object({
    id: z.string().uuid("Invalid payment ID format"),
  })
  .strict();

export const paymentPaginationSchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(50).default(10),
});

export const recordReversalSchema = z
  .object({
    target_transaction_id: z.string().uuid("Invalid target_transaction_id format"),
    amount: z
      .union([
        z.number({ message: "Amount must be a number" }).positive("Amount must be greater than 0"),
        z
          .string()
          .regex(
            /^\d+(\.\d{1,2})?$/,
            "Amount must be a positive decimal with at most 2 decimal places"
          )
          .refine((val) => parseFloat(val) > 0, "Amount must be greater than 0"),
      ])
      .transform((val) => (typeof val === "number" ? val.toFixed(2) : parseFloat(val).toFixed(2))),
    reversal_reference: z
      .string()
      .trim()
      .min(1, "Reversal reference is required")
      .max(100, "Reversal reference cannot exceed 100 characters"),
    reason: z
      .string()
      .trim()
      .min(1, "Reason is required")
      .max(500, "Reason cannot exceed 500 characters"),
  })
  .strict();

