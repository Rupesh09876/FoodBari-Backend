import type { Request, Response, NextFunction } from "express";
import { UserRole } from "../generated/prisma/enums.js";
import { UnauthorizedError, ForbiddenError, HttpError } from "../utils/errors.js";

type RestaurantIdExtractor = string | ((req: Request) => string | undefined | null);

/**
 * Tenant scoping middleware.
 * Guarantees that restaurant owners and managers can only access their assigned restaurant tenant.
 * Platform ADMINs are granted oversight across all restaurant tenants.
 * CUSTOMERs are strictly denied tenant-level management access.
 * Never trusts role or restaurantId from unverified client parameters.
 */
export function requireRestaurantAccess(extractor?: RestaurantIdExtractor) {
  return (req: Request, _res: Response, next: NextFunction): void => {
    if (!req.user) {
      return next(new UnauthorizedError("Authentication required", "UNAUTHORIZED"));
    }

    let targetRestaurantId: string | undefined | null;

    if (typeof extractor === "function") {
      targetRestaurantId = extractor(req);
    } else if (typeof extractor === "string") {
      const val = req.params[extractor];
      targetRestaurantId = Array.isArray(val) ? val[0] : val;
    } else {
      const val = req.params.restaurantId || req.params.id;
      targetRestaurantId = Array.isArray(val) ? val[0] : val;
    }

    if (!targetRestaurantId) {
      return next(
        new HttpError(
          400,
          "BAD_REQUEST",
          "Target restaurant identifier is required for tenant verification"
        )
      );
    }

    // 1. Platform ADMIN possesses global oversight
    if (req.user.role === UserRole.ADMIN) {
      return next();
    }

    // 2. RESTAURANT_OWNER and RESTAURANT_MANAGER are strictly locked to their assigned restaurant
    if (
      req.user.role === UserRole.RESTAURANT_OWNER ||
      req.user.role === UserRole.RESTAURANT_MANAGER
    ) {
      if (!req.user.restaurantId || req.user.restaurantId !== targetRestaurantId) {
        return next(
          new ForbiddenError(
            "Access forbidden: you do not have permission to access another restaurant's data",
            "TENANT_ACCESS_DENIED"
          )
        );
      }
      return next();
    }

    // 3. Any other role (e.g. CUSTOMER) is forbidden
    return next(
      new ForbiddenError(
        "Access forbidden: customer role does not possess tenant management privileges",
        "FORBIDDEN"
      )
    );
  };
}
