import type { Request, Response } from "express";
import { prisma } from "../../config/database.js";
import { env } from "../../config/env.js";

export async function getHealthStatus(_req: Request, res: Response): Promise<void> {
  const startTime = Date.now();
  let dbStatus: "connected" | "disconnected" = "disconnected";
  let dbLatencyMs: number | null = null;

  try {
    const dbPingStart = Date.now();
    await prisma.$queryRaw`SELECT 1`;
    dbLatencyMs = Date.now() - dbPingStart;
    dbStatus = "connected";
  } catch (err: unknown) {
    // Safe error logging: do not expose DB connection string or secrets
    const errorMessage = err instanceof Error ? err.message : "Unknown database error";
    console.error("[HEALTH] Database health check failed:", errorMessage);
    dbStatus = "disconnected";
  }

  const isHealthy = dbStatus === "connected";
  const statusCode = isHealthy ? 200 : 503;

  res.status(statusCode).json({
    status: isHealthy ? "healthy" : "unhealthy",
    timestamp: new Date().toISOString(),
    uptime: Math.floor(process.uptime()),
    environment: env.NODE_ENV,
    responseLatencyMs: Date.now() - startTime,
    services: {
      api: "online",
      database: dbStatus,
      ...(dbLatencyMs !== null ? { databaseLatencyMs: dbLatencyMs } : {}),
    },
  });
}

