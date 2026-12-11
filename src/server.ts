import http from "node:http";
import { app } from "./app.js";
import { env } from "./config/env.js";
import { connectDatabase, disconnectDatabase } from "./config/database.js";

let server: http.Server | null = null;
let isShuttingDown = false;

async function bootstrap(): Promise<void> {
  try {
    console.log("[SERVER] Initializing database connection...");
    await connectDatabase();
    console.log("[SERVER] PostgreSQL database connected successfully.");

    server = http.createServer(app);
    server.listen(env.PORT, env.HOST, () => {
      console.log(`[SERVER] FoodBari API running in ${env.NODE_ENV} mode on http://${env.HOST}:${env.PORT}`);
      console.log(`[SERVER] Health check available at: http://${env.HOST}:${env.PORT}/api/v1/health`);
    });
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : "Unknown startup error";
    console.error("[SERVER] Failed to bootstrap application:", msg);
    await disconnectDatabase().catch(() => {});
    process.exit(1);
  }
}

async function shutdown(signal: string): Promise<void> {
  if (isShuttingDown) return;
  isShuttingDown = true;
  console.log(`\n[SERVER] Received ${signal}. Starting graceful shutdown...`);

  if (server) {
    server.close(async () => {
      console.log("[SERVER] HTTP server closed.");
      try {
        await disconnectDatabase();
        console.log("[SERVER] Database disconnected cleanly.");
      } catch (err: unknown) {
        const msg = err instanceof Error ? err.message : "Disconnect error";
        console.error("[SERVER] Error during database disconnect:", msg);
      } finally {
        process.exit(0);
      }
    });

    // Force shutdown if connections do not close within 10 seconds
    setTimeout(() => {
      console.error("[SERVER] Forced shutdown after timeout.");
      process.exit(1);
    }, 10000).unref();
  } else {
    await disconnectDatabase().catch(() => {});
    process.exit(0);
  }
}

process.on("SIGINT", () => shutdown("SIGINT"));
process.on("SIGTERM", () => shutdown("SIGTERM"));

process.on("unhandledRejection", (reason) => {
  console.error("[SERVER] Unhandled Promise Rejection:", reason);
});

process.on("uncaughtException", (error: Error) => {
  console.error("[SERVER] Uncaught Exception:", error.message);
  shutdown("UNCAUGHT_EXCEPTION");
});

bootstrap();
