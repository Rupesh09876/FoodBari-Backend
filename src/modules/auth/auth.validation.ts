import { z } from "zod";

export const registerSchema = z
  .object({
    email: z
      .string()
      .trim()
      .toLowerCase()
      .email("Invalid email address format")
      .max(255, "Email cannot exceed 255 characters"),
    phone: z
      .string()
      .trim()
      .min(7, "Phone number must be at least 7 characters long")
      .max(50, "Phone number cannot exceed 50 characters")
      .regex(/^[+0-9\s\-()]+$/, "Phone number contains invalid characters"),
    password: z
      .string()
      .min(8, "Password must be at least 8 characters long")
      .max(128, "Password cannot exceed 128 characters"),
  })
  .strict();

export const loginSchema = z
  .object({
    identifier: z
      .string()
      .trim()
      .min(1, "Identifier (email or phone) is required")
      .max(255, "Identifier cannot exceed 255 characters"),
    password: z
      .string()
      .min(1, "Password is required")
      .max(128, "Password cannot exceed 128 characters"),
  })
  .strict();

export const refreshSchema = z
  .object({
    refreshToken: z.string().trim().min(1, "Refresh token is required").optional(),
  })
  .strict();

export const updateProfileSchema = z
  .object({
    name: z.string().trim().max(255, "Name cannot exceed 255 characters").optional(),
    phone: z
      .string()
      .trim()
      .min(7, "Phone number must be at least 7 characters long")
      .max(50, "Phone number cannot exceed 50 characters")
      .regex(/^[+0-9\s\-()]+$/, "Phone number contains invalid characters")
      .optional(),
  })
  .strict();

export type RegisterInput = z.infer<typeof registerSchema>;
export type LoginInput = z.infer<typeof loginSchema>;
export type RefreshInput = z.infer<typeof refreshSchema>;
export type UpdateProfileInput = z.infer<typeof updateProfileSchema>;
