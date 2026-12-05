import multer from "multer";
import { v2 as cloudinary } from "cloudinary";
import path from "node:path";
import fs from "node:fs/promises";
import { existsSync, mkdirSync } from "node:fs";
import crypto from "node:crypto";
import { env } from "../config/env.js";
import { ValidationError, HttpError } from "./errors.js";

// Initialize Cloudinary if credentials are provided
const isCloudinaryConfigured = Boolean(
  env.CLOUDINARY_CLOUD_NAME &&
  env.CLOUDINARY_API_KEY &&
  env.CLOUDINARY_API_SECRET
);

if (isCloudinaryConfigured) {
  cloudinary.config({
    cloud_name: env.CLOUDINARY_CLOUD_NAME,
    api_key: env.CLOUDINARY_API_KEY,
    api_secret: env.CLOUDINARY_API_SECRET,
    secure: true,
  });
}

// Allowed MIME types and extensions
export const ALLOWED_MIME_TYPES = ["image/jpeg", "image/jpg", "image/png", "image/webp"];
export const MAX_FILE_SIZE_BYTES = 5 * 1024 * 1024; // 5 MB

export function validateUploadFile(file: Express.Multer.File): void {
  if (!file) {
    throw new ValidationError("No file provided for upload", "MISSING_FILE");
  }
  if (!ALLOWED_MIME_TYPES.includes(file.mimetype.toLowerCase())) {
    throw new ValidationError(
      `Invalid file type '${file.mimetype}'. Only JPG, JPEG, PNG, and WebP images are allowed.`,
      "INVALID_FILE_TYPE"
    );
  }
  if (file.size > MAX_FILE_SIZE_BYTES) {
    throw new ValidationError(
      `File size (${(file.size / (1024 * 1024)).toFixed(2)} MB) exceeds 5MB limit.`,
      "FILE_TOO_LARGE"
    );
  }
}

// Multer memory storage configuration (buffer kept in memory, no orphaned temp files)
export const imageUploadMiddleware = multer({
  storage: multer.memoryStorage(),
  limits: {
    fileSize: MAX_FILE_SIZE_BYTES,
  },
  fileFilter: (_req, file, cb) => {
    if (!ALLOWED_MIME_TYPES.includes(file.mimetype.toLowerCase())) {
      return cb(
        new ValidationError(
          `Invalid file type '${file.mimetype}'. Only JPG, JPEG, PNG, and WebP images are allowed.`,
          "INVALID_FILE_TYPE"
        )
      );
    }
    cb(null, true);
  },
});

export type ImageFolder = "logos" | "covers" | "menu-items" | "avatars";

export interface UploadResult {
  url: string;
  storageId: string;
}

/**
 * Checks whether persistent cloud storage (Cloudinary) is active.
 */
export function getStorageStatus(): {
  provider: "cloudinary" | "local" | "mock" | "unconfigured";
  isReady: boolean;
  message?: string;
} {
  if (process.env.STORAGE_MOCK === "true") {
    return { provider: "mock", isReady: true };
  }
  if (isCloudinaryConfigured) {
    return { provider: "cloudinary", isReady: true };
  }
  // Safe local persistent storage fallback when Cloudinary is not configured
  return { provider: "local", isReady: true };
}

/**
 * Uploads an image buffer to Cloudinary or configured persistent storage.
 */
export async function uploadImage(
  file: Express.Multer.File,
  folder: ImageFolder
): Promise<UploadResult> {
  if (!file || !file.buffer) {
    throw new ValidationError("No image file provided for upload", "MISSING_FILE");
  }

  // 1. Mock Mode (for deterministic offline unit tests)
  if (process.env.STORAGE_MOCK === "true") {
    const mockId = `foodbari/${folder}/mock_${crypto.randomUUID()}`;
    return {
      url: `https://res.cloudinary.com/foodbari-demo/image/upload/v1/${mockId}.jpg`,
      storageId: mockId,
    };
  }

  // 2. Cloudinary Cloud Storage (Primary)
  if (isCloudinaryConfigured) {
    return new Promise((resolve, reject) => {
      const uploadStream = cloudinary.uploader.upload_stream(
        {
          folder: `foodbari/${folder}`,
          resource_type: "image",
          transformation: [
            { quality: "auto:good" },
            { fetch_format: "auto" },
          ],
        },
        (error, result) => {
          if (error || !result) {
            console.error("[Storage] Cloudinary upload failed:", error);
            return reject(
              new HttpError(
                502,
                "CLOUD_STORAGE_ERROR",
                error?.message || "Failed to upload image to cloud storage"
              )
            );
          }
          resolve({
            url: result.secure_url,
            storageId: result.public_id,
          });
        }
      );

      uploadStream.end(file.buffer);
    });
  }

  // 3. Local Persistent Storage (when explicitly configured as local or when Cloudinary is not configured)
  if (env.UPLOAD_STORAGE_PROVIDER === "local" || !isCloudinaryConfigured) {
    const ext = path.extname(file.originalname) || ".jpg";
    const filename = `${crypto.randomUUID()}${ext}`;
    const uploadDir = path.resolve(process.cwd(), "public/uploads", folder);

    if (!existsSync(uploadDir)) {
      mkdirSync(uploadDir, { recursive: true });
    }

    const filePath = path.join(uploadDir, filename);
    await fs.writeFile(filePath, file.buffer);

    const port = env.PORT || 5000;
    const host = env.HOST === "localhost" || !env.HOST ? `http://localhost:${port}` : `http://${env.HOST}:${port}`;
    return {
      url: `${host}/uploads/${folder}/${filename}`,
      storageId: `local:${folder}/${filename}`,
    };
  }

  // 4. Storage Not Configured
  throw new HttpError(
    503,
    "STORAGE_NOT_CONFIGURED",
    "Cloud storage is not configured. Please configure CLOUDINARY_CLOUD_NAME, CLOUDINARY_API_KEY, and CLOUDINARY_API_SECRET in your backend environment variables."
  );
}

/**
 * Safely removes an image asset from storage to prevent orphaned assets.
 */
export async function deleteImage(storageId?: string | null): Promise<void> {
  if (!storageId) return;

  if (process.env.STORAGE_MOCK === "true") {
    return; // No-op in mock test mode
  }

  try {
    if (storageId.startsWith("local:")) {
      const relativePath = storageId.replace(/^local:/, "");
      const filePath = path.resolve(process.cwd(), "public/uploads", relativePath);
      await fs.unlink(filePath).catch(() => {});
      return;
    }

    if (isCloudinaryConfigured) {
      await cloudinary.uploader.destroy(storageId, { resource_type: "image" });
    }
  } catch (err: any) {
    console.warn(`[Storage] Failed to delete previous image asset '${storageId}':`, err?.message);
  }
}
