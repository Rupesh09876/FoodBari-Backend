import { z } from "zod";
import { UserRole } from "../../generated/prisma/enums.js";

const slugRegex = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const phoneRegex = /^[+0-9\s\-()]+$/;

export const createRestaurantSchema = z
  .object({
    name: z.string().trim().min(1, "Name is required").max(255),
    slug: z
      .string()
      .trim()
      .toLowerCase()
      .max(255)
      .regex(slugRegex, "Slug must contain only lowercase alphanumeric characters and hyphens")
      .optional(),
    phone: z
      .string()
      .trim()
      .min(7, "Phone must be at least 7 characters")
      .max(50, "Phone cannot exceed 50 characters")
      .regex(phoneRegex, "Phone contains invalid characters"),
    email: z
      .string()
      .trim()
      .toLowerCase()
      .email("Invalid email format")
      .max(255),
    district: z.string().trim().min(1, "District is required").max(100),
    addressLine: z.string().trim().min(1, "Address line is required"),
    latitude: z
      .number()
      .min(-90.0, "Latitude must be >= -90")
      .max(90.0, "Latitude must be <= 90"),
    longitude: z
      .number()
      .min(-180.0, "Longitude must be >= -180")
      .max(180.0, "Longitude must be <= 180"),
    maxDeliveryRadiusKm: z
      .number()
      .positive("Max delivery radius must be greater than 0")
      .max(100.0, "Max delivery radius cannot exceed 100km")
      .default(10.0),
    deliveryEnabled: z.boolean().default(true),
    deliveryCharge: z
      .number()
      .min(0, "Delivery charge must be non-negative")
      .default(0.0),
    isActive: z.boolean().default(true),
    password: z
      .string()
      .min(8, "Owner password must be at least 8 characters long")
      .max(128, "Password cannot exceed 128 characters")
      .optional(),
  })
  .strict();

export const updateRestaurantSchema = z
  .object({
    name: z.string().trim().min(1).max(255).optional(),
    phone: z.string().trim().min(7).max(50).regex(phoneRegex).optional(),
    email: z.string().trim().toLowerCase().email().max(255).optional(),
    district: z.string().trim().min(1).max(100).optional(),
    addressLine: z.string().trim().min(1).optional(),
    latitude: z.number().min(-90.0).max(90.0).optional(),
    longitude: z.number().min(-180.0).max(180.0).optional(),
    maxDeliveryRadiusKm: z.number().positive().max(100.0).optional(),
    deliveryEnabled: z.boolean().optional(),
    deliveryCharge: z.number().min(0).optional(),
    isActive: z.boolean().optional(),
  })
  .strict();

export const provisionStaffSchema = z
  .object({
    email: z.string().trim().toLowerCase().email("Invalid email format").max(255),
    phone: z
      .string()
      .trim()
      .min(7, "Phone must be at least 7 characters")
      .max(50, "Phone cannot exceed 50 characters")
      .regex(phoneRegex, "Phone contains invalid characters"),
    role: z.enum([UserRole.RESTAURANT_OWNER, UserRole.RESTAURANT_MANAGER], {
      message: "Staff role must be RESTAURANT_OWNER or RESTAURANT_MANAGER",
    }),
    password: z
      .string()
      .min(8, "Temporary password must be at least 8 characters")
      .max(128)
      .optional(),
    firstLoginMustChangePassword: z.boolean().default(true),
  })
  .strict();

export const changePasswordSchema = z
  .object({
    currentPassword: z.string().min(1, "Current password is required"),
    newPassword: z
      .string()
      .min(8, "New password must be at least 8 characters long")
      .max(128, "New password cannot exceed 128 characters"),
  })
  .strict();

export const restaurantQuerySchema = z
  .object({
    page: z.coerce.number().int().min(1).default(1),
    limit: z.coerce.number().int().min(1).max(100).default(20),
    search: z.string().trim().optional(),
    district: z.string().trim().optional(),
    isActive: z
      .enum(["true", "false"])
      .transform((val) => val === "true")
      .optional(),
  })
  .strict();

export type CreateRestaurantInput = z.infer<typeof createRestaurantSchema>;
export type UpdateRestaurantInput = z.infer<typeof updateRestaurantSchema>;
export type ProvisionStaffInput = z.infer<typeof provisionStaffSchema>;
export type ChangePasswordInput = z.infer<typeof changePasswordSchema>;
export type RestaurantQueryInput = z.infer<typeof restaurantQuerySchema>;
