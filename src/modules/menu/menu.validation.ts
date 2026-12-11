import { z } from "zod";

export const createMenuItemSchema = z
  .object({
    categoryId: z.string().uuid("Invalid category UUID format"),
    name: z
      .string()
      .trim()
      .min(1, "Menu item name is required")
      .max(255, "Menu item name cannot exceed 255 characters"),
    description: z.string().trim().max(1000).optional(),
    price: z
      .number()
      .min(0, "Price must be non-negative")
      .max(999999.99, "Price exceeds maximum allowable amount")
      .transform((val) => Math.round(val * 100) / 100),
    isAvailable: z.boolean().default(true),
    imageUrl: z.string().nullable().optional(),
    imageStorageId: z.string().trim().nullable().optional(),
  })
  .strict();

export const updateMenuItemSchema = z
  .object({
    categoryId: z.string().uuid("Invalid category UUID format").optional(),
    name: z
      .string()
      .trim()
      .min(1, "Menu item name cannot be empty")
      .max(255, "Menu item name cannot exceed 255 characters")
      .optional(),
    description: z.string().trim().max(1000).nullable().optional(),
    price: z
      .number()
      .min(0, "Price must be non-negative")
      .max(999999.99, "Price exceeds maximum allowable amount")
      .transform((val) => Math.round(val * 100) / 100)
      .optional(),
    isAvailable: z.boolean().optional(),
    imageUrl: z.string().nullable().optional(),
    imageStorageId: z.string().trim().nullable().optional(),
  })
  .strict();

export const menuItemQuerySchema = z
  .object({
    categoryId: z.string().uuid().optional(),
    isAvailable: z
      .enum(["true", "false"])
      .transform((val) => val === "true")
      .optional(),
    search: z.string().trim().optional(),
  })
  .strict();

export type CreateMenuItemInput = z.infer<typeof createMenuItemSchema>;
export type UpdateMenuItemInput = z.infer<typeof updateMenuItemSchema>;
export type MenuItemQueryInput = z.infer<typeof menuItemQuerySchema>;

