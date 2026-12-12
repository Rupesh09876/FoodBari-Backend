import { Router } from "express";
import { authenticate } from "../../middleware/authenticate.js";
import { requireRole } from "../../middleware/authorize.js";
import { UserRole } from "../../generated/prisma/enums.js";
import { adminRefundController } from "./admin.refund.controller.js";

export const adminRefundRouter = Router();

// Strictly protect all admin refund routes: Requires authenticated ADMIN user
adminRefundRouter.use(authenticate, requireRole(UserRole.ADMIN));

// List refunds
adminRefundRouter.get("/", (req, res, next) =>
  adminRefundController.listRefunds(req, res, next)
);

// Get refund by ID
adminRefundRouter.get("/:id", (req, res, next) =>
  adminRefundController.getRefundById(req, res, next)
);

// Process refund (PENDING -> PROCESSING)
adminRefundRouter.post("/:id/process", (req, res, next) =>
  adminRefundController.processRefund(req, res, next)
);

// Complete refund (PROCESSING -> COMPLETED)
adminRefundRouter.post("/:id/complete", (req, res, next) =>
  adminRefundController.completeRefund(req, res, next)
);

// Fail refund (PROCESSING -> FAILED)
adminRefundRouter.post("/:id/fail", (req, res, next) =>
  adminRefundController.failRefund(req, res, next)
);

// Retry refund (FAILED -> PROCESSING)
adminRefundRouter.post("/:id/retry", (req, res, next) =>
  adminRefundController.retryRefund(req, res, next)
);

// Cancel refund (FAILED -> archived cancellation)
adminRefundRouter.post("/:id/cancel", (req, res, next) =>
  adminRefundController.cancelRefund(req, res, next)
);

