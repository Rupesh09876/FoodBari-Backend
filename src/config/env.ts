import dotenv from "dotenv";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { z } from "zod";

// Load environment variables from cwd first; if not found, load from Backend root
dotenv.config();
if (!process.env.DATABASE_URL) {
  const currentDir = path.dirname(fileURLToPath(import.meta.url));
  dotenv.config({ path: path.resolve(currentDir, "../../.env") });
}

const envSchema = z
  .object({
    NODE_ENV: z.enum(["development", "production", "test"]).default("development"),
    PORT: z.coerce.number().int().positive().default(5000),
    HOST: z.string().default("localhost"),
    FRONTEND_URL: z.string().url("FRONTEND_URL must be a valid URL").default("http://localhost:5173"),
    DATABASE_URL: z.string().min(1, "DATABASE_URL is required"),
    JWT_ACCESS_SECRET: z.string().min(16, "JWT_ACCESS_SECRET must be at least 16 characters long"),
    JWT_REFRESH_SECRET: z.string().min(16, "JWT_REFRESH_SECRET must be at least 16 characters long"),
    JWT_ACCESS_EXPIRES_IN: z.string().default("15m"),
    JWT_REFRESH_EXPIRES_IN: z.string().default("7d"),
    WHATSAPP_ADMIN_PHONE: z
      .string({
        message: "WHATSAPP_ADMIN_PHONE is required",
      })
      .trim()
      .min(1, "WHATSAPP_ADMIN_PHONE is required")
      .regex(/^\+?[1-9]\d{7,14}$/, "WHATSAPP_ADMIN_PHONE must be a valid E.164 phone number"),
    CLOUDINARY_CLOUD_NAME: z.string().trim().optional(),
    CLOUDINARY_API_KEY: z.string().trim().optional(),
    CLOUDINARY_API_SECRET: z.string().trim().optional(),
    UPLOAD_STORAGE_PROVIDER: z.enum(["cloudinary", "local", "mock"]).default("cloudinary"),
  })
  .superRefine((data, ctx) => {
    if (
      data.NODE_ENV === "production" &&
      (!data.WHATSAPP_ADMIN_PHONE || data.WHATSAPP_ADMIN_PHONE.trim().length === 0)
    ) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: "WHATSAPP_ADMIN_PHONE is required in production environment",
        path: ["WHATSAPP_ADMIN_PHONE"],
      });
    }
  });

const parsed = envSchema.safeParse(process.env);

if (!parsed.success) {
  const issues = parsed.error.issues
    .map((issue) => `  - ${issue.path.join(".") || "config"}: ${issue.message}`)
    .join("\n");
  
  // Safe error logging: print names and rules violated, never print secret values
  console.error("[FATAL] Environment variable validation failed:\n" + issues);
  process.exit(1);
}

export const env = parsed.data;
export type Env = z.infer<typeof envSchema>;
