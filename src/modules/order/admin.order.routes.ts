import { Router } from "express";
import { authenticate } from "../../middleware/authenticate.js";
import { requireRole } from "../../middleware/authorize.js";
import { UserRole } from "../../generated/prisma/enums.js";
import { adminOrderController } from "./admin.order.controller.js";

export const adminOrderRouter = Router();

// Strictly protect all admin order routes: Requires authenticated ADMIN user
adminOrderRouter.use(authenticate, requireRole(UserRole.ADMIN));

// Forward order to restaurants
adminOrderRouter.post("/:id/forward", (req, res, next) =>
  adminOrderController.forwardOrder(req, res, next)
);

