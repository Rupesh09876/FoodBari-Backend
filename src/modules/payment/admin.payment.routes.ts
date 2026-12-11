import { Router } from "express";
import { authenticate } from "../../middleware/authenticate.js";
import { requireRole } from "../../middleware/authorize.js";
import { UserRole } from "../../generated/prisma/enums.js";
import { adminPaymentController } from "./admin.payment.controller.js";

export const adminPaymentRouter = Router();

// Strictly protect all admin payment routes: Requires authenticated ADMIN user
adminPaymentRouter.use(authenticate, requireRole(UserRole.ADMIN));

// List pending payments
adminPaymentRouter.get("/pending", (req, res, next) =>
  adminPaymentController.getPending(req, res, next)
);

// Get payment by ID
adminPaymentRouter.get("/:id", (req, res, next) =>
  adminPaymentController.getById(req, res, next)
);

// Record payment receipt
adminPaymentRouter.post("/:id/receipts", (req, res, next) =>
  adminPaymentController.recordReceipt(req, res, next)
);

// Record payment reversal
adminPaymentRouter.post("/:id/reversals", (req, res, next) =>
  adminPaymentController.recordReversal(req, res, next)
);

