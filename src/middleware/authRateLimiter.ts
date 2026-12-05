import { rateLimit } from "express-rate-limit";
import type { Request, Response } from "express";
import { env } from "../config/env.js";

/**
 * Dedicated rate limiter for authentication endpoints (/api/v1/auth/*)
 * Prevents brute-force credential stuffing and registration spam.
 */
export const authRateLimiter = rateLimit({
  windowMs: 15 * 60 * 1000, // 15 minutes
  limit: env.NODE_ENV === "production" ? 30 : 500, // 30 in production, 500 in dev/test
  standardHeaders: "draft-8",
  legacyHeaders: false,
  handler: (_req: Request, res: Response) => {
    res.status(429).json({
      success: false,
      error: {
        code: "TOO_MANY_AUTH_ATTEMPTS",
        message: "Too many authentication attempts from this IP address. Please try again after 15 minutes.",
      },
    });
  },
});

