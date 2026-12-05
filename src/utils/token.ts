import crypto from "node:crypto";
import jwt from "jsonwebtoken";
import { env } from "../config/env.js";
import type { AccessTokenPayload } from "../modules/auth/auth.types.js";
import { UnauthorizedError } from "./errors.js";

/**
 * Parses a duration string (e.g., "15m", "1h", "7d", "30s") into milliseconds.
 */
export function parseDurationToMs(duration: string): number {
  const match = duration.trim().match(/^(\d+)\s*(s|m|h|d|w)?$/i);
  if (!match) {
    const parsed = Number(duration);
    return isNaN(parsed) ? 7 * 24 * 60 * 60 * 1000 : parsed;
  }

  const value = parseInt(match[1], 10);
  const unit = (match[2] || "ms").toLowerCase();

  switch (unit) {
    case "s":
      return value * 1000;
    case "m":
      return value * 60 * 1000;
    case "h":
      return value * 60 * 60 * 1000;
    case "d":
      return value * 24 * 60 * 60 * 1000;
    case "w":
      return value * 7 * 24 * 60 * 60 * 1000;
    default:
      return value;
  }
}

/**
 * Signs a short-lived JWT access token containing user identity and authorization claims.
 */
export function signAccessToken(payload: AccessTokenPayload): string {
  return jwt.sign(payload, env.JWT_ACCESS_SECRET, {
    algorithm: "HS256",
    expiresIn: env.JWT_ACCESS_EXPIRES_IN as jwt.SignOptions["expiresIn"],
  });
}

/**
 * Verifies a JWT access token and returns its decoded payload.
 * Restricts cryptographic validation strictly to HS256 and validates claims integrity.
 */
export function verifyAccessToken(token: string): AccessTokenPayload {
  try {
    const decoded = jwt.verify(token, env.JWT_ACCESS_SECRET, {
      algorithms: ["HS256"],
    }) as AccessTokenPayload & jwt.JwtPayload;

    if (
      !decoded ||
      typeof decoded !== "object" ||
      !decoded.userId ||
      typeof decoded.userId !== "string" ||
      decoded.userId.trim() === ""
    ) {
      throw new UnauthorizedError("Invalid access token payload", "INVALID_TOKEN");
    }

    return {
      userId: decoded.userId,
      email: decoded.email,
      role: decoded.role,
      restaurantId: decoded.restaurantId ?? null,
      tokenVersion: typeof decoded.tokenVersion === "number" ? decoded.tokenVersion : 0,
    };
  } catch (err: unknown) {
    if (err instanceof UnauthorizedError) {
      throw err;
    }
    if (err instanceof jwt.TokenExpiredError) {
      throw new UnauthorizedError("Access token has expired", "TOKEN_EXPIRED");
    }
    if (err instanceof jwt.JsonWebTokenError || err instanceof SyntaxError) {
      throw new UnauthorizedError("Invalid access token", "INVALID_TOKEN");
    }
    throw new UnauthorizedError("Authentication failed", "UNAUTHORIZED");
  }
}

/**
 * Generates a cryptographically strong random refresh token, its SHA-256 hash, and expiry date.
 */
export function generateRefreshToken(): {
  rawToken: string;
  tokenHash: string;
  expiresAt: Date;
} {
  const rawToken = crypto.randomBytes(40).toString("hex");
  const tokenHash = hashRefreshToken(rawToken);
  const ttlMs = parseDurationToMs(env.JWT_REFRESH_EXPIRES_IN);
  const expiresAt = new Date(Date.now() + ttlMs);

  return { rawToken, tokenHash, expiresAt };
}

/**
 * Computes a SHA-256 hash of a raw refresh token string.
 */
export function hashRefreshToken(rawToken: string): string {
  return crypto.createHash("sha256").update(rawToken).digest("hex");
}

