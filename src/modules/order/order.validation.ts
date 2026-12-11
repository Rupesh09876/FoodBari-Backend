import { z } from "zod";
import { SubOrderStatus } from "../../generated/prisma/enums.js";

const checkoutItemSchema = z
  .object({
    menu_item_id: z.string().uuid("Invalid menu_item_id format"),
    quantity: z
      .number({ message: "Quantity must be an integer" })
      .int("Quantity must be an integer")
      .min(1, "Quantity must be at least 1")
      .max(100, "Quantity cannot exceed 100"),
    options: z
      .array(z.string(), { message: "Options must be an array of strings" })
      .max(0, "Item customization options and add-ons are not supported in V2.5")
      .optional()
      .default([]),
  })
  .strict();

export const checkoutSchema = z
  .object({
    address_id: z.string().uuid("Invalid address_id format"),
    items: z
      .array(checkoutItemSchema, { message: "Cart items must be an array" })
      .min(1, "Cart cannot be empty")
      .refine(
        (items) => {
          const ids = items.map((i) => i.menu_item_id);
          return new Set(ids).size === ids.length;
        },
        {
          message: "Duplicate menu items in cart. Combine quantities into a single item entry.",
        }
      ),
    customer_notes: z
      .string()
      .trim()
      .max(500, "Customer notes cannot exceed 500 characters")
      .optional()
      .nullable(),
  })
  .strict();

export const orderIdParamSchema = z
  .object({
    id: z.string().uuid("Invalid order ID format"),
  })
  .strict();

export const orderPaginationSchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(50).default(10),
});

export const subOrderIdParamSchema = z
  .object({
    id: z.string().uuid("Invalid sub-order ID format"),
  })
  .strict();

export const subOrderStatusTransitionSchema = z
  .object({
    status: z.enum(
      [
        SubOrderStatus.PENDING_FORWARD,
        SubOrderStatus.FORWARDED_TO_RESTAURANT,
        SubOrderStatus.ACCEPTED,
        SubOrderStatus.REJECTED,
        SubOrderStatus.PREPARING,
        SubOrderStatus.READY_FOR_DELIVERY,
        SubOrderStatus.OUT_FOR_DELIVERY,
        SubOrderStatus.DELIVERED,
        SubOrderStatus.CANCELLED,
      ],
      {
        message: "Invalid sub-order status",
      }
    ),
    reason: z
      .string()
      .trim()
      .max(500, "Reason cannot exceed 500 characters")
      .optional()
      .nullable(),
  })
  .strict();

export const restaurantSubOrdersQuerySchema = z
  .object({
    page: z.coerce
      .number({ message: "Page must be a valid number" })
      .int("Page must be an integer")
      .min(1, "Page must be at least 1")
      .default(1),
    limit: z.coerce
      .number({ message: "Limit must be a valid number" })
      .int("Limit must be an integer")
      .min(1, "Limit must be at least 1")
      .max(50, "Limit cannot exceed 50")
      .default(20),
    status: z
      .enum(
        [
          SubOrderStatus.PENDING_FORWARD,
          SubOrderStatus.FORWARDED_TO_RESTAURANT,
          SubOrderStatus.ACCEPTED,
          SubOrderStatus.REJECTED,
          SubOrderStatus.PREPARING,
          SubOrderStatus.READY_FOR_DELIVERY,
          SubOrderStatus.OUT_FOR_DELIVERY,
          SubOrderStatus.DELIVERED,
          SubOrderStatus.CANCELLED,
        ],
        {
          message: "Invalid sub-order status filter",
        }
      )
      .optional(),
    sort: z.enum(["asc", "desc"]).default("desc"),
  })
  .strict();



