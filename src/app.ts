import express from "express";
import helmet from "helmet";
import cors from "cors";
import cookieParser from "cookie-parser";
import path from "node:path";
import { env } from "./config/env.js";
import { apiRateLimiter } from "./middleware/rateLimiter.js";
import { notFoundHandler } from "./middleware/notFoundHandler.js";
import { errorHandler } from "./middleware/errorHandler.js";
import { healthRouter } from "./modules/health/health.routes.js";
import { authRouter } from "./modules/auth/auth.routes.js";
import { adminRestaurantRouter } from "./modules/restaurant/admin.restaurant.routes.js";
import { publicRestaurantRouter } from "./modules/restaurant/public.restaurant.routes.js";
import { categoryRouter } from "./modules/category/category.routes.js";
import { menuItemRouter } from "./modules/menu/menu.routes.js";
import { addressRouter } from "./modules/address/address.routes.js";
import { orderRouter } from "./modules/order/order.routes.js";
import { adminPaymentRouter } from "./modules/payment/admin.payment.routes.js";
import { adminOrderRouter } from "./modules/order/admin.order.routes.js";
import { restaurantOrderRouter } from "./modules/order/restaurant.order.routes.js";
import { adminRefundRouter } from "./modules/refund/admin.refund.routes.js";
import { restaurantProfileRouter } from "./modules/restaurant/restaurant.profile.routes.js";

export const app = express();

// 1. Security Headers
app.use(
  helmet({
    crossOriginResourcePolicy: { policy: "cross-origin" },
  })
);

// 2. CORS Configuration for configured frontend
const allowedOrigins = [
  env.FRONTEND_URL,
  "http://localhost:5173",
  "http://127.0.0.1:5173",
  "http://localhost:3000",
  "http://127.0.0.1:3000",
];

app.use(
  cors({
    origin: (origin, callback) => {
      // Allow requests with no origin (e.g. mobile apps, curl, server-to-server)
      if (!origin) return callback(null, true);
      if (allowedOrigins.includes(origin) || /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(origin)) {
        return callback(null, true);
      }
      return callback(null, false);
    },
    credentials: true,
    methods: ["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
    allowedHeaders: [
      "Content-Type",
      "Authorization",
      "Idempotency-Key",
      "X-Requested-With",
    ],
  })
);

// 3. Body and Cookie Parsers
app.use(express.json({ limit: "10mb" }));
app.use(express.urlencoded({ extended: true, limit: "10mb" }));
app.use(cookieParser());
app.use(
  "/uploads",
  (req, res, next) => {
    res.setHeader("Cross-Origin-Resource-Policy", "cross-origin");
    res.setHeader("Access-Control-Allow-Origin", "*");
    next();
  },
  express.static(path.resolve(process.cwd(), "public/uploads"))
);

// 4. Rate Limiting for all API routes
app.use("/api", apiRateLimiter);

// 5. Mount API Routes under /api/v1
const apiV1Router = express.Router();
apiV1Router.use("/health", healthRouter);
apiV1Router.use("/auth", authRouter);
apiV1Router.use("/admin/restaurants", adminRestaurantRouter);
apiV1Router.use("/restaurants", publicRestaurantRouter);
apiV1Router.use("/restaurant/categories", categoryRouter);
apiV1Router.use("/restaurant/menu-items", menuItemRouter);
apiV1Router.use("/restaurant/profile", restaurantProfileRouter);
apiV1Router.use("/addresses", addressRouter);
apiV1Router.use("/orders", orderRouter);
apiV1Router.use("/admin/payments", adminPaymentRouter);
apiV1Router.use("/admin/orders", adminOrderRouter);
apiV1Router.use("/restaurant/sub-orders", restaurantOrderRouter);
apiV1Router.use("/admin/refunds", adminRefundRouter);

app.use("/api/v1", apiV1Router);

// 6. Centralized 404 & Error Handling
app.use(notFoundHandler);
app.use(errorHandler);

