import type { Request, Response, NextFunction } from "express";
import { env } from "../config/env.js";

export interface AppError extends Error {
  statusCode?: number;
  code?: string;
  details?: unknown;
}

export function errorHandler(
  err: AppError,
  _req: Request,
  res: Response,
  next: NextFunction
): void {
  if (res.headersSent) {
    return next(err);
  }

  const statusCode = err.statusCode || (res.statusCode >= 400 ? res.statusCode : 500);
  const code = err.code || (statusCode === 500 ? "INTERNAL_SERVER_ERROR" : "BAD_REQUEST");
  
  // Safe logging: log internal message, but never expose connection strings or secrets to client
  console.error(`[ERROR] [${code}] [${statusCode}]:`, err.message);
  if (statusCode === 500 && env.NODE_ENV === "development") {
    console.error(err.stack);
  }

  const clientMessage = statusCode === 500 && env.NODE_ENV === "production"
    ? "An internal server error occurred. Please try again later."
    : err.message || "An unexpected error occurred.";

  res.status(statusCode).json({
    success: false,
    error: {
      code,
      message: clientMessage,
      ...(env.NODE_ENV === "development" && err.details ? { details: err.details } : {}),
    },
  });
}

