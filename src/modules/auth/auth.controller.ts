import type { Request, Response, NextFunction, CookieOptions } from "express";
import { env } from "../../config/env.js";
import { parseDurationToMs } from "../../utils/token.js";
import { UnauthorizedError, ValidationError } from "../../utils/errors.js";
import { registerSchema, loginSchema, refreshSchema, updateProfileSchema } from "./auth.validation.js";
import { changePasswordSchema } from "../restaurant/restaurant.validation.js";
import { validateUploadFile } from "../../utils/storage.js";
import { authService } from "./auth.service.js";

const REFRESH_COOKIE_NAME = "refreshToken";

function getRefreshTokenCookieOptions(): CookieOptions {
  return {
    httpOnly: true,
    secure: env.NODE_ENV === "production",
    sameSite: "lax",
    path: "/api/v1/auth",
    maxAge: parseDurationToMs(env.JWT_REFRESH_EXPIRES_IN),
  };
}

export class AuthController {
  async register(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const parsed = registerSchema.safeParse(req.body);
      if (!parsed.success) {
        throw new ValidationError("Invalid registration data", parsed.error.issues);
      }

      const result = await authService.registerCustomer(parsed.data);

      res.cookie(
        REFRESH_COOKIE_NAME,
        result.rawRefreshToken,
        getRefreshTokenCookieOptions()
      );

      res.status(201).json({
        success: true,
        message: "Customer registered successfully",
        data: {
          user: result.user,
          accessToken: result.accessToken,
        },
      });
    } catch (err) {
      next(err);
    }
  }

  async login(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const parsed = loginSchema.safeParse(req.body);
      if (!parsed.success) {
        throw new ValidationError("Invalid login credentials", parsed.error.issues);
      }

      const result = await authService.login(parsed.data);

      res.cookie(
        REFRESH_COOKIE_NAME,
        result.rawRefreshToken,
        getRefreshTokenCookieOptions()
      );

      res.status(200).json({
        success: true,
        message: "Login successful",
        data: {
          user: result.user,
          accessToken: result.accessToken,
        },
      });
    } catch (err) {
      res.clearCookie(REFRESH_COOKIE_NAME, {
        path: "/api/v1/auth",
        httpOnly: true,
        secure: env.NODE_ENV === "production",
        sameSite: "lax",
      });
      next(err);
    }
  }

  async refresh(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      // Refresh token can come from HTTP-only cookie or request body
      const rawRefreshToken =
        (req.cookies && req.cookies[REFRESH_COOKIE_NAME]) ||
        (req.body && req.body.refreshToken);

      if (!rawRefreshToken || typeof rawRefreshToken !== "string") {
        throw new UnauthorizedError(
          "Refresh token is required via cookie or request body",
          "MISSING_TOKEN"
        );
      }

      const result = await authService.refresh(rawRefreshToken);

      res.cookie(
        REFRESH_COOKIE_NAME,
        result.rawRefreshToken,
        getRefreshTokenCookieOptions()
      );

      res.status(200).json({
        success: true,
        message: "Access token refreshed successfully",
        data: {
          user: result.user,
          accessToken: result.accessToken,
        },
      });
    } catch (err) {
      res.clearCookie(REFRESH_COOKIE_NAME, {
        path: "/api/v1/auth",
        httpOnly: true,
        secure: env.NODE_ENV === "production",
        sameSite: "lax",
      });
      next(err);
    }
  }

  async logout(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const rawRefreshToken =
        (req.cookies && req.cookies[REFRESH_COOKIE_NAME]) ||
        (req.body && req.body.refreshToken);

      await authService.logout(rawRefreshToken);

      res.clearCookie(REFRESH_COOKIE_NAME, {
        path: "/api/v1/auth",
        httpOnly: true,
        secure: env.NODE_ENV === "production",
        sameSite: "lax",
      });

      res.status(200).json({
        success: true,
        message: "Logged out successfully",
      });
    } catch (err) {
      next(err);
    }
  }

  async changePassword(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      if (!req.user) {
        throw new UnauthorizedError("Authentication required", "UNAUTHORIZED");
      }

      const parsed = changePasswordSchema.safeParse(req.body);
      if (!parsed.success) {
        throw new ValidationError("Invalid password change data", parsed.error.issues);
      }

      const result = await authService.changePassword(req.user.id, parsed.data, req.ip);

      res.cookie(
        REFRESH_COOKIE_NAME,
        result.rawRefreshToken,
        getRefreshTokenCookieOptions()
      );

      res.status(200).json({
        success: true,
        message: "Password changed successfully",
        data: {
          user: result.user,
          accessToken: result.accessToken,
        },
      });
    } catch (err) {
      next(err);
    }
  }

  async me(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      if (!req.user) {
        throw new UnauthorizedError("Authentication required", "UNAUTHORIZED");
      }

      const user = await authService.getMe(req.user.id);

      res.status(200).json({
        success: true,
        data: {
          user,
        },
      });
    } catch (err) {
      next(err);
    }
  }

  async updateProfile(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      if (!req.user) {
        throw new UnauthorizedError("Authentication required", "UNAUTHORIZED");
      }

      const parsed = updateProfileSchema.safeParse(req.body);
      if (!parsed.success) {
        throw new ValidationError("Invalid profile update data", parsed.error.issues);
      }

      const user = await authService.updateProfile(req.user.id, parsed.data, req.ip);

      res.status(200).json({
        success: true,
        message: "Profile updated successfully",
        data: {
          user,
        },
      });
    } catch (err) {
      next(err);
    }
  }

  async updateAvatar(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      if (!req.user) {
        throw new UnauthorizedError("Authentication required", "UNAUTHORIZED");
      }

      if (!req.file) {
        throw new ValidationError("No avatar image file provided", "MISSING_FILE");
      }

      validateUploadFile(req.file);

      const user = await authService.updateAvatar(req.user.id, req.file, req.ip);

      res.status(200).json({
        success: true,
        message: "Avatar updated successfully",
        data: {
          user,
        },
      });
    } catch (err) {
      next(err);
    }
  }

  async removeAvatar(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      if (!req.user) {
        throw new UnauthorizedError("Authentication required", "UNAUTHORIZED");
      }

      const user = await authService.removeAvatar(req.user.id, req.ip);

      res.status(200).json({
        success: true,
        message: "Avatar removed successfully",
        data: {
          user,
        },
      });
    } catch (err) {
      next(err);
    }
  }
}

export const authController = new AuthController();

