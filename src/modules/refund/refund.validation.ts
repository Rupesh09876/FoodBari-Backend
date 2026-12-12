import { z } from "zod";
import { PaymentMethod, RefundRequestStatus } from "../../generated/prisma/enums.js";

export const completeRefundSchema = z
  .object({
    refund_method: z.enum(
      [
        PaymentMethod.ESEWA,
        PaymentMethod.KHALTI,
        PaymentMethod.BANK_TRANSFER,
        PaymentMethod.OTHER_MANUAL,
      ],
      {
        message: "Invalid refund method. Supported: ESEWA, KHALTI, BANK_TRANSFER, OTHER_MANUAL",
      }
    ),
    refund_reference: z
      .string()
      .trim()
      .min(1, "Refund reference is required")
      .max(100, "Refund reference cannot exceed 100 characters"),
    notes: z
      .string()
      .trim()
      .max(500, "Notes cannot exceed 500 characters")
      .optional()
      .nullable(),
  })
  .strict();

export const failRefundSchema = z
  .object({
    failure_reason: z
      .string()
      .trim()
      .min(1, "Failure reason is required")
      .max(500, "Failure reason cannot exceed 500 characters"),
  })
  .strict();

export const cancelRefundSchema = z
  .object({
    cancellation_reason: z
      .string()
      .trim()
      .min(1, "Cancellation reason is required")
      .max(500, "Cancellation reason cannot exceed 500 characters"),
  })
  .strict();

export const refundIdParamSchema = z
  .object({
    id: z.string().uuid("Invalid refund request ID format"),
  })
  .strict();

export const listRefundsQuerySchema = z
  .object({
    status: z.nativeEnum(RefundRequestStatus).optional(),
    payment_id: z.string().uuid("Invalid payment_id format").optional(),
    parent_order_id: z.string().uuid("Invalid parent_order_id format").optional(),
    page: z.coerce.number().int().min(1).default(1),
    limit: z.coerce.number().int().min(1).max(50).default(10),
  })
  .strict();

