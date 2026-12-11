import { prisma } from "../../config/database.js";
import { NotFoundError, ForbiddenError, ValidationError } from "../../utils/errors.js";
import { createAuditLog } from "../../utils/audit.js";
import { uploadImage, deleteImage } from "../../utils/storage.js";
import type { RestaurantResponse, UpdateRestaurantDto } from "./restaurant.types.js";

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function formatRestaurantProfile(r: any): RestaurantResponse {
  if (!r) {
    throw new NotFoundError("Restaurant profile record is empty", "RESTAURANT_NOT_FOUND");
  }
  return {
    id: r.id,
    name: r.name || "Unnamed Kitchen",
    slug: r.slug || "",
    phone: r.phone || "",
    email: r.email || "",
    district: r.district || "",
    addressLine: r.addressLine || "",
    latitude: Number.isFinite(Number(r.latitude)) ? Number(r.latitude) : 27.7172,
    longitude: Number.isFinite(Number(r.longitude)) ? Number(r.longitude) : 85.3240,
    maxDeliveryRadiusKm: Number.isFinite(Number(r.maxDeliveryRadiusKm)) ? Number(r.maxDeliveryRadiusKm) : 10.0,
    deliveryEnabled: r.deliveryEnabled !== false,
    deliveryCharge: Number.isFinite(Number(r.deliveryCharge)) ? Number(r.deliveryCharge) : 0.0,
    isActive: Boolean(r.isActive !== false),
    logoUrl: r.logoUrl ?? null,
    logoStorageId: r.logoStorageId ?? null,
    coverImageUrl: r.coverImageUrl ?? null,
    coverImageStorageId: r.coverImageStorageId ?? null,
    createdAt: r.createdAt instanceof Date ? r.createdAt : new Date(r.createdAt || Date.now()),
    updatedAt: r.updatedAt instanceof Date ? r.updatedAt : new Date(r.updatedAt || Date.now()),
  };
}

export class RestaurantProfileService {
  /**
   * Retrieves restaurant profile for authorized staff.
   */
  async getProfile(restaurantId: string): Promise<RestaurantResponse> {
    if (!restaurantId || !UUID_REGEX.test(restaurantId)) {
      throw new ValidationError(`Invalid restaurant ID format: '${restaurantId}'`, "INVALID_RESTAURANT_ID");
    }

    const restaurant = await prisma.restaurant.findUnique({
      where: { id: restaurantId },
    });

    if (!restaurant) {
      throw new NotFoundError(
        `Restaurant with ID '${restaurantId}' not found or is currently unavailable`,
        "RESTAURANT_NOT_FOUND"
      );
    }

    return formatRestaurantProfile(restaurant);
  }

  /**
   * Updates non-image restaurant metadata safely without overwriting images.
   */
  async updateProfile(
    restaurantId: string,
    dto: UpdateRestaurantDto,
    userId: string,
    ipAddress?: string
  ): Promise<RestaurantResponse> {
    const existing = await prisma.restaurant.findUnique({
      where: { id: restaurantId },
    });

    if (!existing) {
      throw new NotFoundError("Restaurant not found", "RESTAURANT_NOT_FOUND");
    }

    const data: any = {};
    if (dto.name !== undefined) data.name = dto.name.trim();
    if (dto.phone !== undefined) data.phone = dto.phone.trim();
    if (dto.district !== undefined) data.district = dto.district.trim();
    if (dto.addressLine !== undefined) data.addressLine = dto.addressLine.trim();
    if (dto.latitude !== undefined) data.latitude = dto.latitude;
    if (dto.longitude !== undefined) data.longitude = dto.longitude;
    if (dto.maxDeliveryRadiusKm !== undefined) data.maxDeliveryRadiusKm = dto.maxDeliveryRadiusKm;
    if (dto.deliveryEnabled !== undefined) data.deliveryEnabled = dto.deliveryEnabled;
    if (dto.deliveryCharge !== undefined) data.deliveryCharge = dto.deliveryCharge;

    const updated = await prisma.$transaction(async (tx) => {
      const res = await tx.restaurant.update({
        where: { id: restaurantId },
        data,
      });

      await createAuditLog({
        userId,
        action: "RESTAURANT_PROFILE_UPDATED",
        entityName: "Restaurant",
        entityId: restaurantId,
        oldValues: existing,
        newValues: data,
        ipAddress,
        tx,
      });

      return res;
    });

    return formatRestaurantProfile(updated);
  }

  /**
   * Uploads and replaces restaurant logo/profile image.
   */
  async updateLogo(
    restaurantId: string,
    file: Express.Multer.File,
    userId: string,
    ipAddress?: string
  ): Promise<RestaurantResponse> {
    const existing = await prisma.restaurant.findUnique({
      where: { id: restaurantId },
    });

    if (!existing) {
      throw new NotFoundError("Restaurant not found", "RESTAURANT_NOT_FOUND");
    }

    // Upload to persistent storage
    const uploadResult = await uploadImage(file, "logos");

    try {
      const updated = await prisma.$transaction(async (tx) => {
        const res = await tx.restaurant.update({
          where: { id: restaurantId },
          data: {
            logoUrl: uploadResult.url,
            logoStorageId: uploadResult.storageId,
          },
        });

        await createAuditLog({
          userId,
          action: "RESTAURANT_LOGO_UPDATED",
          entityName: "Restaurant",
          entityId: restaurantId,
          oldValues: { logoUrl: existing.logoUrl, logoStorageId: existing.logoStorageId },
          newValues: { logoUrl: uploadResult.url, logoStorageId: uploadResult.storageId },
          ipAddress,
          tx,
        });

        return res;
      });

      // Safely delete previous logo asset if one existed
      if (existing.logoStorageId && existing.logoStorageId !== uploadResult.storageId) {
        await deleteImage(existing.logoStorageId);
      }

      return formatRestaurantProfile(updated);
    } catch (err) {
      // If DB update fails, clean up the newly uploaded asset to avoid orphaned files
      await deleteImage(uploadResult.storageId);
      throw err;
    }
  }

  /**
   * Removes restaurant logo image.
   */
  async removeLogo(
    restaurantId: string,
    userId: string,
    ipAddress?: string
  ): Promise<RestaurantResponse> {
    const existing = await prisma.restaurant.findUnique({
      where: { id: restaurantId },
    });

    if (!existing) {
      throw new NotFoundError("Restaurant not found", "RESTAURANT_NOT_FOUND");
    }

    const updated = await prisma.$transaction(async (tx) => {
      const res = await tx.restaurant.update({
        where: { id: restaurantId },
        data: {
          logoUrl: null,
          logoStorageId: null,
        },
      });

      await createAuditLog({
        userId,
        action: "RESTAURANT_LOGO_REMOVED",
        entityName: "Restaurant",
        entityId: restaurantId,
        oldValues: { logoUrl: existing.logoUrl, logoStorageId: existing.logoStorageId },
        newValues: { logoUrl: null, logoStorageId: null },
        ipAddress,
        tx,
      });

      return res;
    });

    if (existing.logoStorageId) {
      await deleteImage(existing.logoStorageId);
    }

    return formatRestaurantProfile(updated);
  }

  /**
   * Uploads and replaces restaurant cover/banner image.
   */
  async updateCover(
    restaurantId: string,
    file: Express.Multer.File,
    userId: string,
    ipAddress?: string
  ): Promise<RestaurantResponse> {
    const existing = await prisma.restaurant.findUnique({
      where: { id: restaurantId },
    });

    if (!existing) {
      throw new NotFoundError("Restaurant not found", "RESTAURANT_NOT_FOUND");
    }

    // Upload to persistent storage
    const uploadResult = await uploadImage(file, "covers");

    try {
      const updated = await prisma.$transaction(async (tx) => {
        const res = await tx.restaurant.update({
          where: { id: restaurantId },
          data: {
            coverImageUrl: uploadResult.url,
            coverImageStorageId: uploadResult.storageId,
          },
        });

        await createAuditLog({
          userId,
          action: "RESTAURANT_COVER_UPDATED",
          entityName: "Restaurant",
          entityId: restaurantId,
          oldValues: { coverImageUrl: existing.coverImageUrl, coverImageStorageId: existing.coverImageStorageId },
          newValues: { coverImageUrl: uploadResult.url, coverImageStorageId: uploadResult.storageId },
          ipAddress,
          tx,
        });

        return res;
      });

      // Safely delete previous cover asset if one existed
      if (existing.coverImageStorageId && existing.coverImageStorageId !== uploadResult.storageId) {
        await deleteImage(existing.coverImageStorageId);
      }

      return formatRestaurantProfile(updated);
    } catch (err) {
      await deleteImage(uploadResult.storageId);
      throw err;
    }
  }

  /**
   * Removes restaurant cover image.
   */
  async removeCover(
    restaurantId: string,
    userId: string,
    ipAddress?: string
  ): Promise<RestaurantResponse> {
    const existing = await prisma.restaurant.findUnique({
      where: { id: restaurantId },
    });

    if (!existing) {
      throw new NotFoundError("Restaurant not found", "RESTAURANT_NOT_FOUND");
    }

    const updated = await prisma.$transaction(async (tx) => {
      const res = await tx.restaurant.update({
        where: { id: restaurantId },
        data: {
          coverImageUrl: null,
          coverImageStorageId: null,
        },
      });

      await createAuditLog({
        userId,
        action: "RESTAURANT_COVER_REMOVED",
        entityName: "Restaurant",
        entityId: restaurantId,
        oldValues: { coverImageUrl: existing.coverImageUrl, coverImageStorageId: existing.coverImageStorageId },
        newValues: { coverImageUrl: null, coverImageStorageId: null },
        ipAddress,
        tx,
      });

      return res;
    });

    if (existing.coverImageStorageId) {
      await deleteImage(existing.coverImageStorageId);
    }

    return formatRestaurantProfile(updated);
  }
}

export const restaurantProfileService = new RestaurantProfileService();

