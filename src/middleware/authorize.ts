import type { Request, Response, NextFunction } from "express";
import type { UserRole } from "../generated/prisma/enums.js";
import { UnauthorizedError, ForbiddenError } from "../utils/errors.js";

/**
 * Role-based authorization middleware.
 * Verifies that the authenticated user possesses one of the allowed roles.
 */
export function requireRole(...allowedRoles: UserRole[]) {
  return (req: Request, _res: Response, next: NextFunction): void => {
    if (!req.user) {
      return next(new UnauthorizedError("Authentication required", "UNAUTHORIZED"));
    }

    if (!allowedRoles.includes(req.user.role)) {
      return next(
        new ForbiddenError(
          "Access forbidden: insufficient role permissions",
          "FORBIDDEN"
        )
      );
    }

    next();
  };
}

