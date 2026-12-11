import type { Request, Response, NextFunction } from "express";
import { restaurantProfileService } from "./restaurant.profile.service.js";
import { ForbiddenError, ValidationError } from "../../utils/errors.js";
import { UserRole } from "../../generated/prisma/enums.js";
import { updateRestaurantSchema } from "./restaurant.validation.js";

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function resolveRestaurantId(req: Request): string {
  const user = req.user;
  if (!user) {
    throw new ForbiddenError("Unauthenticated", "UNAUTHORIZED");
  }

  // Admin can target a specific restaurant if provided, or defaults to assigned
  if (user.role === UserRole.ADMIN) {
    const rawTarget = (req.query.restaurantId as string) || (req.params.restaurantId as string) || user.restaurantId;
    const target = rawTarget && rawTarget !== "undefined" && rawTarget !== "null" ? rawTarget.trim() : null;
    if (!target) {
      throw new ValidationError("Restaurant ID must be provided for Admin context", "MISSING_RESTAURANT_ID");
    }
    if (!UUID_REGEX.test(target)) {
      throw new ValidationError(`Invalid restaurant ID format: '${target}'`, "INVALID_RESTAURANT_ID");
    }
    return target;
  }

  // Restaurant Owners and Managers are strictly locked to their assigned tenant
  if (!user.restaurantId || user.restaurantId === "undefined" || user.restaurantId === "null") {
    throw new ForbiddenError(
      "Your staff account is not assigned to any restaurant. Please contact a platform administrator.",
      "NO_RESTAURANT_ASSIGNED"
    );
  }

  if (!UUID_REGEX.test(user.restaurantId)) {
    throw new ValidationError(
      `Assigned restaurant ID '${user.restaurantId}' is malformed`,
      "INVALID_RESTAURANT_ID"
    );
  }

  return user.restaurantId;
}

export class RestaurantProfileController {
  async getProfile(req: Request, res: Response, next: NextFunction) {
    try {
      const restaurantId = resolveRestaurantId(req);
      const profile = await restaurantProfileService.getProfile(restaurantId);
      res.status(200).json({ status: "success", data: { restaurant: profile } });
    } catch (err) {
      next(err);
    }
  }

  async updateProfile(req: Request, res: Response, next: NextFunction) {
    try {
      const restaurantId = resolveRestaurantId(req);
      const validatedBody = updateRestaurantSchema.parse(req.body);
      const profile = await restaurantProfileService.updateProfile(
        restaurantId,
        validatedBody,
        req.user!.id,
        req.ip
      );
      res.status(200).json({ status: "success", data: { restaurant: profile } });
    } catch (err) {
      next(err);
    }
  }

  async uploadLogo(req: Request, res: Response, next: NextFunction) {
    try {
      const restaurantId = resolveRestaurantId(req);
      if (!req.file) {
        throw new ValidationError("No logo file provided for upload", "MISSING_FILE");
      }

      const profile = await restaurantProfileService.updateLogo(
        restaurantId,
        req.file,
        req.user!.id,
        req.ip
      );
      res.status(200).json({ status: "success", data: { restaurant: profile } });
    } catch (err) {
      next(err);
    }
  }

  async removeLogo(req: Request, res: Response, next: NextFunction) {
    try {
      const restaurantId = resolveRestaurantId(req);
      const profile = await restaurantProfileService.removeLogo(
        restaurantId,
        req.user!.id,
        req.ip
      );
      res.status(200).json({ status: "success", data: { restaurant: profile } });
    } catch (err) {
      next(err);
    }
  }

  async uploadCover(req: Request, res: Response, next: NextFunction) {
    try {
      const restaurantId = resolveRestaurantId(req);
      if (!req.file) {
        throw new ValidationError("No cover file provided for upload", "MISSING_FILE");
      }

      const profile = await restaurantProfileService.updateCover(
        restaurantId,
        req.file,
        req.user!.id,
        req.ip
      );
      res.status(200).json({ status: "success", data: { restaurant: profile } });
    } catch (err) {
      next(err);
    }
  }

  async removeCover(req: Request, res: Response, next: NextFunction) {
    try {
      const restaurantId = resolveRestaurantId(req);
      const profile = await restaurantProfileService.removeCover(
        restaurantId,
        req.user!.id,
        req.ip
      );
      res.status(200).json({ status: "success", data: { restaurant: profile } });
    } catch (err) {
      next(err);
    }
  }
}

export const restaurantProfileController = new RestaurantProfileController();

