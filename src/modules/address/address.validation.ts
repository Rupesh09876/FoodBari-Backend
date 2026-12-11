import { z } from "zod";

export const createAddressSchema = z
  .object({
    addressLine: z
      .string({ message: "Address line is required" })
      .trim()
      .min(3, "Address line must be at least 3 characters")
      .max(500, "Address line cannot exceed 500 characters"),
    landmark: z
      .string()
      .trim()
      .max(255, "Landmark cannot exceed 255 characters")
      .optional()
      .nullable(),
    district: z
      .string({ message: "District is required" })
      .trim()
      .min(2, "District must be at least 2 characters")
      .max(100, "District cannot exceed 100 characters"),
    latitude: z
      .number({ message: "Latitude must be a valid number" })
      .refine((val) => Number.isFinite(val), { message: "Latitude must be a finite number" })
      .refine((val) => val >= -90.0 && val <= 90.0, {
        message: "Latitude must be between -90.0 and 90.0 degrees",
      }),
    longitude: z
      .number({ message: "Longitude must be a valid number" })
      .refine((val) => Number.isFinite(val), { message: "Longitude must be a finite number" })
      .refine((val) => val >= -180.0 && val <= 180.0, {
        message: "Longitude must be between -180.0 and 180.0 degrees",
      }),
    isDefault: z.boolean().optional().default(false),
  })
  .strict();

export const updateAddressSchema = z
  .object({
    addressLine: z
      .string()
      .trim()
      .min(3, "Address line must be at least 3 characters")
      .max(500, "Address line cannot exceed 500 characters")
      .optional(),
    landmark: z
      .string()
      .trim()
      .max(255, "Landmark cannot exceed 255 characters")
      .optional()
      .nullable(),
    district: z
      .string()
      .trim()
      .min(2, "District must be at least 2 characters")
      .max(100, "District cannot exceed 100 characters")
      .optional(),
    latitude: z
      .number({ message: "Latitude must be a valid number" })
      .refine((val) => Number.isFinite(val), { message: "Latitude must be a finite number" })
      .refine((val) => val >= -90.0 && val <= 90.0, {
        message: "Latitude must be between -90.0 and 90.0 degrees",
      })
      .optional(),
    longitude: z
      .number({ message: "Longitude must be a valid number" })
      .refine((val) => Number.isFinite(val), { message: "Longitude must be a finite number" })
      .refine((val) => val >= -180.0 && val <= 180.0, {
        message: "Longitude must be between -180.0 and 180.0 degrees",
      })
      .optional(),
    isDefault: z.boolean().optional(),
  })
  .strict();

export const addressIdParamSchema = z.object({
  id: z.string().uuid("Invalid address ID format"),
});

