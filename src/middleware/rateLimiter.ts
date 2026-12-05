import { rateLimit } from "express-rate-limit";
import type { Request, Response } from "express";

export const apiRateLimiter = rateLimit({
  windowMs: 15 * 60 * 1000, // 15 minutes
  limit: 300, // 300 requests per 15 minutes per IP
  standardHeaders: "draft-8", // Return standard RateLimit headers
  legacyHeaders: false, // Disable the `X-RateLimit-*` headers
  handler: (_req: Request, res: Response) => {
    res.status(429).json({
      success: false,
      error: {
        code: "TOO_MANY_REQUESTS",
        message: "Too many requests from this IP address. Please try again after 15 minutes.",
      },
    });
  },
});

