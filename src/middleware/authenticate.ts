import type { Request, Response, NextFunction } from "express";
import { prisma } from "../config/database.js";
import { verifyAccessToken } from "../utils/token.js";
import { UnauthorizedError, ForbiddenError } from "../utils/errors.js";

/**
 * Authentication middleware.
 * Verifies Bearer JWT access token and validates active database state.
 */
export async function authenticate(
  req: Request,
  _res: Response,
  next: NextFunction
): Promise<void> {
  try {
    const authHeader = req.headers.authorization;
    if (!authHeader || !authHeader.startsWith("Bearer ")) {
      throw new UnauthorizedError(
        "Authentication token is missing or malformed",
        "UNAUTHORIZED"
      );
    }

    const token = authHeader.substring(7).trim();
    if (!token) {
      throw new UnauthorizedError("Bearer token is empty", "UNAUTHORIZED");
    }

    // 1. Verify JWT signature, structure, and expiration
    const payload = verifyAccessToken(token);

    // 2. Verify current database state of the user
    const user = await prisma.user.findUnique({
      where: { id: payload.userId },
      select: {
        id: true,
        email: true,
        phone: true,
        role: true,
        restaurantId: true,
        tokenVersion: true,
        firstLoginMustChangePassword: true,
        isActive: true,
      },
    });

    if (!user) {
      throw new UnauthorizedError("User account not found", "USER_NOT_FOUND");
    }

    if (!user.isActive) {
      throw new ForbiddenError(
        "Account is inactive. Please contact system support.",
        "ACCOUNT_INACTIVE"
      );
    }

    // 3. Verify token version against user's token version in database
    // (Invalidates tokens on security-sensitive actions like password change or token theft)
    if (user.tokenVersion !== payload.tokenVersion) {
      throw new UnauthorizedError(
        "Session has expired or was revoked. Please log in again.",
        "SESSION_REVOKED"
      );
    }

    // 4. Enforce first-login password change gating
    // If the account was provisioned with temporary credentials, it is restricted to
    // changing password, reading own profile, or logging out.
    if (user.firstLoginMustChangePassword) {
      const rawPath = req.originalUrl ? req.originalUrl.split("?")[0] : (req.baseUrl || "") + (req.path || "");
      const normalizedPath = rawPath.replace(/\/+/g, "/").replace(/\/+$/, "");
      const isAllowed =
        normalizedPath === "/api/v1/auth/change-password" ||
        normalizedPath === "/api/v1/auth/me" ||
        normalizedPath === "/api/v1/auth/logout";

      if (!isAllowed) {
        throw new ForbiddenError(
          "Password change required. You must change your temporary password before accessing system features.",
          "PASSWORD_CHANGE_REQUIRED"
        );
      }
    }

    // 5. Attach verified user to request
    req.user = user;
    next();
  } catch (err) {
    next(err);
  }
}

